// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DocumentList } from '@/types/documents';

import type {
	RinspaceAgentCompileResult,
	RinspaceAgentDiagnosticSource,
} from './RinspaceAgentTools';

import { observeMaps } from './RinspaceAgentPreview';

type CompilerSource = 'latex' | 'typst' | 'external';

export interface RinspaceAgentCompileState {
	diagnostics: readonly RinspaceAgentDiagnosticSource[];
	metadata: DocumentList['projectMetadata'];
	revision: number;
	busy: boolean;
	compileLatex: (mainFile: string, signal?: AbortSignal) => Promise<void>;
	compileTypst: (mainFile: string, signal?: AbortSignal) => Promise<void>;
	compileExternal: (compilerId: string, mainFile: string) => Promise<void>;
	compileMarkdown: (mainFile: string, signal?: AbortSignal) => Promise<RinspaceAgentCompileResult>;
	pdf?: (source: CompilerSource) => Uint8Array | undefined;
	generation?: (source: CompilerSource) => number;
	outputBytes: (source: CompilerSource) => number | undefined;
}

interface RinspaceAgentCompileDependencies {
	signal?: AbortSignal;
	trustedOnly?: boolean;
	getState: () => RinspaceAgentCompileState;
	resolveCompiler: (
		format: string,
		compilerId?: string,
	) => Readonly<{ id: string }> | undefined;
	wait?: (milliseconds: number) => Promise<void>;
	maxPollAttempts?: number;
	pollIntervalMs?: number;
}

const waitForTimeout = (milliseconds: number): Promise<void> =>
	new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds));

export async function compileConfiguredProject({
	signal, trustedOnly, getState,
	resolveCompiler,
	wait = waitForTimeout,
	maxPollAttempts = 40,
	pollIntervalMs = 25,
}: RinspaceAgentCompileDependencies): Promise<RinspaceAgentCompileResult> {
	signal?.throwIfAborted();
	const initial = getState();
	if (initial.busy) throw new Error('A TeXlyre compilation is already running');
	const metadata = initial.metadata;
	const managedBuild = metadata?.managedBuild;
	if (managedBuild?.status === 'invalid') throw new Error(managedBuild.message);

	const format =
		managedBuild?.status === 'valid'
			? managedBuild.format
			: (metadata?.type ?? 'latex');
	const configuredMain =
		managedBuild?.status === 'valid' ? managedBuild.entry : metadata?.mainFile;
	if (!configuredMain)
		throw new Error('The project has no configured main file');
	const mainFile = configuredMain.startsWith('/')
		? configuredMain
		: `/${configuredMain}`;
	if (mainFile.split('/').slice(1).some(s => !s || s === '..' || s === '.' || /[\\\0\r\n]/.test(s)))
		throw new Error('入口路径超出项目范围。');
	if (format === 'markdown') {
		const result = await (signal ? initial.compileMarkdown(mainFile, signal) : initial.compileMarkdown(mainFile));
		signal?.throwIfAborted();
		return result;
	}
	if (format === 'pdf') {
		throw new Error('A PDF source project has no text compilation step');
	}

	const provider = resolveCompiler(
		format,
		managedBuild ? undefined : metadata?.compilerId,
	);
	if (!provider)
		throw new Error(`Configured compiler is unavailable for ${format}`);
	const source: CompilerSource =
		provider.id === 'internal:latex'
			? 'latex'
			: provider.id === 'internal:typst'
				? 'typst'
				: 'external';
	if (trustedOnly && (source === 'external' || format !== source))
		throw new Error('琳仅能运行内置编译器，外部服务请在编辑器中单独配置和使用。');
	const startRevision = initial.revision;
	const prior = initial.diagnostics.find(item => item.id === source);
	const priorPdf = initial.pdf?.(source);
	const maps = initial.pdf && await observeMaps(source);
	let keepMap = false;
	try {
		signal?.throwIfAborted();
		if (getState().busy) throw new Error('A TeXlyre compilation is already running');
		if (source === 'latex') await (signal ? initial.compileLatex(mainFile, signal) : initial.compileLatex(mainFile));
		else if (source === 'typst') await (signal ? initial.compileTypst(mainFile, signal) : initial.compileTypst(mainFile));
		else await initial.compileExternal(provider.id, mainFile);

		let finalState = getState();
		let diagnostic = finalState.diagnostics.find((item) => item.id === source);
		let published = false;
		for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
			signal?.throwIfAborted();
			finalState = getState();
			diagnostic = finalState.diagnostics.find((item) => item.id === source);
			if (
				finalState.revision > startRevision &&
				diagnostic && (
					finalState.generation?.(source) !== initial.generation?.(source) ||
					prior?.status !== diagnostic.status || prior?.error !== diagnostic.error ||
					prior?.log !== diagnostic.log || finalState.pdf?.(source) !== priorPdf
				) &&
				diagnostic.status !== 'idle' &&
				diagnostic.status !== 'running'
			) {
				published = true;
				break;
			}
			await wait(pollIntervalMs);
		}
		if (
			!published ||
			!diagnostic ||
			(diagnostic.status !== 'success' && diagnostic.status !== 'error')
		) {
			throw new Error('The configured compiler did not publish a final result');
		}
		const output = finalState.pdf?.(source);
		const pdf = output && output[0] === 37 && output[1] === 80 && output[2] === 68 && output[3] === 70 &&
			output !== priorPdf && diagnostic.status === 'success' && output.byteLength &&
			output.byteLength <= 32 * 1024 * 1024 ? output : undefined;
		const active = () => {
			const state = getState();
			return !state.busy && state.pdf?.(source) === pdf && state.generation?.(source) === finalState.generation?.(source);
		};
		keepMap = !!(maps && pdf);
		return {
			...(pdf ? { preview: { pdf, reverse: maps?.reverse(active), locate: maps?.bind(mainFile, active), dispose: () => maps?.dispose() } } : {}),
			compilerId: provider.id,
			mainFile,
			status: diagnostic.status,
			error: diagnostic.error,
			log: diagnostic.log,
			outputBytes: pdf?.byteLength ?? finalState.outputBytes(source),
		};
	} finally {
		if (!keepMap) maps?.dispose();
	}
}

export class AgentBuildRunner {
	private pending?: AbortController;
	constructor(private readonly notify: (running: boolean) => void, private readonly limit = 120000) {}

	stop = () => this.pending?.abort();

	async run(options: RinspaceAgentCompileDependencies) {
		if (this.pending) throw new Error('已有编译正在进行。');
		options.signal?.throwIfAborted();
		const own = new AbortController();
		this.pending = own;
		const stop = () => own.abort();
		options.signal?.addEventListener('abort', stop, { once: true });
		const timeout = setTimeout(stop, this.limit);
		const cancelled = new Promise<never>((_, reject) => {
			own.signal.addEventListener('abort', () => reject(new Error('编译已取消或超时。')), { once: true });
		});
		this.notify(true);
		try {
			return await Promise.race([cancelled, compileConfiguredProject({ ...options, signal: own.signal, trustedOnly: true })]);
		} finally {
			options.signal?.removeEventListener('abort', stop);
			clearTimeout(timeout);
			this.pending = undefined;
			this.notify(false);
		}
	}
}
