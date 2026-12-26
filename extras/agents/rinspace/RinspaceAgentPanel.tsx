// SPDX-License-Identifier: AGPL-3.0-or-later
import { rinspaceAuthoringActivity } from '../../workspace/rinspace/RinspaceAuthoringActivity';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
	AgentApprovalCard,
	AgentDiffFile,
	AgentMessageList,
	AgentToolView,
	type AgentMessageView,
	type ToolActivityStatus,
} from '@rinspacehq/cline-embed/ui';
import '@rinspacehq/cline-embed/styles.css';

import type { AgentPanelProps } from '@/plugins/PluginInterface';
import { ChevronDownIcon, ChevronUpIcon } from '@/components/common/Icons';
import { useCollab } from '@/hooks/useCollab';
import { useExternalTypesetter } from '@/hooks/useExternalTypesetter';
import { useLaTeX } from '@/hooks/useLaTeX';
import { useSecrets } from '@/hooks/useSecrets';
import { saveProjectEditorDrafts } from '@/services/EditorFileSaveService';
import { useSettings } from '@/hooks/useSettings';
import { useTypst } from '@/hooks/useTypst';
import { collabService } from '@/services/CollabService';
import { autoSaveService } from '@/services/AutoSaveService';
import { editorDraftService } from '@/services/EditorDraftService';
import { fileStoreService } from '@/services/FileStoreService';
import { gitService } from '@/services/GitService';
import { gitSyncService } from '@/services/GitSyncService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { typesetterRegistryService } from '@/services/TypesetterRegistryService';
import type { DocumentList } from '@/types/documents';
import {
	RinspaceAgentController,
	isRinspaceAgentRunResumable,
	loadRinspaceAgentConfig,
	loadRinspaceAgentRun,
	reconcileRinspaceAgentMessages,
	type RinspaceAgentConfig,
	type RinspaceAgentViewState,
} from './RinspaceAgentRuntime';
import {
	clearAgentState,
	loadAgentState,
	saveAgentState,
	settledAgentMessages,
} from './RinspaceAgentPersistence';
import {
	compileConfiguredProject,
	type RinspaceAgentCompileState,
} from './RinspaceAgentCompile';
import { rinspaceAgentTheme } from './RinspaceAgentTheme';
import type {
	RinspaceAgentDiagnosticSource,
	RinspaceAgentCompileResult,
	RinspaceAgentToolHost,
} from './RinspaceAgentTools';
import { AgentCommitScope } from './RinspaceAgentCommitScope';
import { RinspaceAgentBill } from './RinspaceAgentBill';
import type { RinspaceAgentBilling } from './RinspaceAgentBilling';
import { RinspaceAnswer } from './RinspaceAnswer';
import { AgentContextBar, PromptContent } from './RinspaceAgentContext';
import { useAgentDraft, useEditorContext, byteSize, splitPrompt, withReferences } from './RinspaceAgentDraft';
import { AgentHistory } from './RinspaceAgentHistory';
import { archiveConversation, discussion } from './RinspaceAgentArchive';
import { changedLineCounts, type PatchReceipt } from './RinspaceAgentReview';
import { ReviewPanel } from './RinspaceReviewPanel';
import './styles.css';

type AgentMessage = RinspaceAgentViewState['snapshot']['messages'][number];
type AgentMessagePart = AgentMessage['content'][number];

const TOOL_LABELS: Readonly<Record<string, string>> = {
	list_project_files: '列出项目文件',
	read_project_files: '读取项目文件',
	search_project: '搜索项目',
	read_compile_diagnostics: '读取编译诊断',
	git_status: '检查 Git 状态',
	compile_project: '编译项目',
	apply_project_patch: '修改项目文件',
	create_project_file: '新建项目文件',
	rename_project_file: '重命名项目文件',
	delete_project_file: '删除项目文件',
	create_git_commit: '创建 Git 提交',
	push_git_commits: 'Push Git 提交',
};

const TOOL_DETAIL_LIMIT = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedJson(value: unknown): string {
	let text: string;
	try {
		text = JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		text = '[无法显示工具详情]';
	}
	return text.length > TOOL_DETAIL_LIMIT
		? `${text.slice(0, TOOL_DETAIL_LIMIT)}\n…（详情已截断）`
		: text;
}

function ToolDiffs({ output }: { output: unknown }) {
	if (!isRecord(output) || !Array.isArray(output.comparisons)) return null;
	const comparisons = output.comparisons.filter(
		(comparison): comparison is Record<string, unknown> =>
			isRecord(comparison) &&
			typeof comparison.path === 'string' &&
			typeof comparison.before === 'string' &&
			typeof comparison.after === 'string',
	);
	if (comparisons.length === 0) return null;
	return (
		<div className='rinspace-agent-diffs' aria-label='项目文件差异'>
			{comparisons.map((comparison) => {
				const path = comparison.path as string;
				const before = comparison.before as string;
				const after = comparison.after as string;
				const counts = changedLineCounts(before, after);
				return (
					<AgentDiffFile
						key={path}
						path={path}
						additions={counts.additions}
						deletions={counts.deletions}
						onCopyPath={() => void navigator.clipboard?.writeText(path)}
					>
						<div className='rinspace-agent-diff-columns'>
							<div>
								<strong>修改前</strong>
								<pre>{before}</pre>
							</div>
							<div>
								<strong>修改后</strong>
								<pre>{after}</pre>
							</div>
						</div>
					</AgentDiffFile>
				);
			})}
		</div>
	);
}

function actionLabel(name: string, result?: Extract<AgentMessagePart, { type: 'tool-result' }>) {
	const label = TOOL_LABELS[name] ?? name;
	if (!result) return label;
	const output = result.output;
	if (result.isError) {
		const reason = isRecord(output) && output.error;
		if (reason === '当前为只读模式') return '只读模式 · 已跳过' + label;
		if (reason === '用户补充了要求，请按新要求重新判断') return '收到补充 · 已跳过' + label;
		if (reason === '任务已停止') return '已停止 · ' + label;
		return label + '失败';
	}
	if (isRecord(output) && typeof output.path === 'string') {
		const verb: Record<string, string> = {
			apply_project_patch: '已修改', create_project_file: '已创建',
			rename_project_file: '已重命名为', delete_project_file: '已删除',
		};
		if (verb[name]) return verb[name] + ' ' + output.path;
	}
	return label + '完成';
}

function toolStatus(
	part: Extract<AgentMessagePart, { type: 'tool-call' }>,
	resultById: ReadonlyMap<string, Extract<AgentMessagePart, { type: 'tool-result' }>>,
	pendingToolCalls: ReadonlySet<string>,
): ToolActivityStatus {
	const result = resultById.get(part.toolCallId);
	if (result) return result.isError ? 'error' : 'success';
	return pendingToolCalls.has(part.toolCallId) ? 'pending' : 'running';
}

function MessageContent({
	message,
	pendingToolCalls,
	resultById,
}: {
	message: AgentMessage;
	pendingToolCalls: ReadonlySet<string>;
	resultById: ReadonlyMap<
		string,
		Extract<AgentMessagePart, { type: 'tool-result' }>
	>;
}) {
	return (
		<div className='rinspace-agent-message-parts'>
			{message.content.map((part, index) => {
				if (part.type === 'text' && message.role === 'user') return <PromptContent key={index} text={part.text} />;
				if (part.type === 'text' && message.role === 'assistant') return <RinspaceAnswer key={index} source={part.text} />;
				if (part.type === 'text' || part.type === 'reasoning') {
					return <p key={`${part.type}-${index}`}>{part.text}</p>;
				}
				if (part.type === 'tool-call') {
					const result = resultById.get(part.toolCallId);
					return (
						<AgentToolView
							key={`call-${part.toolCallId}`}
							label={actionLabel(part.toolName, result)}
							status={toolStatus(part, resultById, pendingToolCalls)}
						>
							{result ? (
								<>
									<ToolDiffs output={result.output} />
									<pre>{boundedJson(result.output)}</pre>
									<details>
										<summary>调用参数</summary>
										<pre>{boundedJson(part.input)}</pre>
									</details>
								</>
							) : <pre>{boundedJson(part.input)}</pre>}
						</AgentToolView>
					);
				}
				if (part.type === 'tool-result') {
					return (
						<AgentToolView
							key={`result-${part.toolCallId}`}
							label={actionLabel(part.toolName, part)}
							status={part.isError ? 'error' : 'success'}
						>
							<ToolDiffs output={part.output} />
							<pre>{boundedJson(part.output)}</pre>
						</AgentToolView>
					);
				}
				if (part.type === 'file') {
					return <pre key={`file-${index}`}>{part.path}\n{part.content}</pre>;
				}
				return null;
			})}
		</div>
	);
}

const ScopedAgentPanel: React.FC<AgentPanelProps> = ({
	context,
	projectId,
	collapsed: controlledCollapsed,
	onCollapsedChange,
}) => {
	const managed = context.mode === 'managed' ? context : null;
	const actorId = managed?.identity.actorId;
	const savedState = useMemo(
		() => (actorId ? loadAgentState(actorId, projectId) : null),
		[actorId, projectId],
	);
	const { data: project, changeData: changeProject } = useCollab<DocumentList>();
	const latex = useLaTeX();
	const typst = useTypst();
	const external = useExternalTypesetter();
	const secrets = useSecrets();
	const { getSetting } = useSettings();
	const [internalCollapsed, setInternalCollapsed] = useState(false);
	const collapsed = controlledCollapsed ?? internalCollapsed;
	const setCollapsed = (next: boolean) => {
		if (controlledCollapsed === undefined) setInternalCollapsed(next);
		onCollapsedChange?.(next);
	};
	const scope = 'lin:' + JSON.stringify([actorId, projectId]);
	const { prompt, mode, pinned, setPrompt, setMode, setPinned, restoreInputs } = useAgentDraft(scope);
	const editorContext = useEditorContext(projectId);
	const [history, setHistory] = useState(false);
	const [reviews, setReviews] = useState<PatchReceipt[]>([]);
	const [reviewing, setReviewing] = useState(false);
	const reviewLock = useRef(false);
	const [commitScope] = useState(() => new AgentCommitScope());
	const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
	const [config, setConfig] = useState<RinspaceAgentConfig | null>(null);
	const [controller, setController] = useState<RinspaceAgentController | null>(null);
	const [view, setView] = useState<RinspaceAgentViewState | null>(null);
	const [billing, setBilling] = useState<RinspaceAgentBilling | null>(null);
	const [billingStale, setBillingStale] = useState(false);
	const [restoring, setRestoring] = useState(savedState !== null);
	const [starting, setStarting] = useState(false);
	const [stopped, setStopped] = useState(false);
	const [error, setError] = useState('');
	const [markdownDiagnostic, setMarkdownDiagnostic] =
		useState<RinspaceAgentDiagnosticSource>({
			id: 'markdown',
			status: 'idle',
			error: null,
			log: '',
		});
	const mounted = useRef(true);
	const lifecycleAbort = useRef<AbortController | null>(null);
	const pendingCreateAbort = useRef<AbortController | null>(null);
	const controllerRef = useRef<RinspaceAgentController | null>(null);
	const startPending = useRef(false);
	const taskGeneration = useRef(0);
	const composing = useRef(false);
	const composerRef = useRef<HTMLTextAreaElement>(null);
	const restoreStarted = useRef(false);
	const restoredBillRun = useRef<string | null>(null);
	const pageUnloading = useRef(false);
	const toolState = useRef<RinspaceAgentCompileState & {
		documents: DocumentList['documents'];
	}>({
		documents: [],
		diagnostics: [],
		metadata: undefined,
		revision: 0,
		busy: false,
		compileLatex: async () => undefined,
		compileTypst: async () => undefined,
		compileExternal: async () => undefined,
		compileMarkdown: async () => {
			throw new Error('Markdown preview is not ready');
		},
		outputBytes: () => undefined,
	});
	const diagnostics = useMemo<RinspaceAgentDiagnosticSource[]>(
		() => [
			{
				id: 'latex',
				status: latex.isCompiling
					? 'running'
					: latex.compileError || latex.logIndicator === 'error'
						? 'error'
						: latex.logIndicator === 'success'
							? 'success'
							: 'idle',
				error: latex.compileError,
				log: latex.compileLog,
			},
			{
				id: 'typst',
				status: typst.isCompiling
					? 'running'
					: typst.compileError || typst.logIndicator === 'error'
						? 'error'
						: typst.logIndicator === 'success'
							? 'success'
							: 'idle',
				error: typst.compileError,
				log: typst.compileLog,
			},
			{
				id: 'external',
				status: external.isCompiling
					? 'running'
					: external.compileError || external.logIndicator === 'error'
						? 'error'
						: external.logIndicator === 'success'
							? 'success'
							: 'idle',
				error: external.compileError,
				log: external.compileLog,
			},
			markdownDiagnostic,
		],
		[
			external.compileError,
			external.compileLog,
			external.isCompiling,
			external.logIndicator,
			markdownDiagnostic,
			latex.compileError,
			latex.compileLog,
			latex.isCompiling,
			latex.logIndicator,
			typst.compileError,
			typst.compileLog,
			typst.isCompiling,
			typst.logIndicator,
		],
	);
	useEffect(() => {
		const compileMarkdown = async (
			mainFile: string,
		): Promise<RinspaceAgentCompileResult> => {
			setMarkdownDiagnostic({
				id: 'markdown',
				status: 'running',
				error: null,
				log: '',
			});
			try {
				const nodes = await fileStoreService.getAllFiles(false, false, false);
				const sources = await fileStoreService.getFilesByIds(nodes.filter(file =>
					file.type === 'file' && (file.path.endsWith('.md') || file.path === mainFile)).map(file => file.id));
				const files = new Map<string, string>();
				for (const file of sources) {
					hostFileEditorService.flush(projectId, file.id);
					const open = hostFileEditorService.read(projectId, file.id);
					const draft = editorDraftService.peek({ projectId, fileId: file.id });
					const live = file.documentId ? await collabService.readDocumentContent(projectId, file.documentId) : undefined;
					const stored = typeof file.content === 'string' ? file.content
						: file.content instanceof ArrayBuffer ? new TextDecoder('utf-8', { fatal: true }).decode(file.content) : undefined;
					const value = open ?? draft?.document.toString() ?? live ?? stored;
					if (value !== undefined) files.set(file.path.replace(/^\//, ''), value);
				}
				const [{ compileMarkdownProjectPreview }, { getEnabledMilkdownPluginIds }] =
					await Promise.all([
						import('../../viewers/milkdown/compileMarkdownPreview'),
						import('../../viewers/milkdown/settings'),
					]);
				const result = await compileMarkdownProjectPreview(
					mainFile, files,
					Boolean(managed?.binding.repositoryFullName?.startsWith('b/')),
					getEnabledMilkdownPluginIds(getSetting),
				);
				const compiled: RinspaceAgentCompileResult = {
					compilerId: 'milkdown-preview',
					mainFile,
					status: 'success',
					error: null,
					log: result.log,
					outputBytes: result.outputBytes,
				};
				setMarkdownDiagnostic({
					id: 'markdown',
					status: 'success',
					error: null,
					log: result.log,
				});
				return compiled;
			} catch (reason) {
				const message = reason instanceof Error ? reason.message : String(reason);
				setMarkdownDiagnostic({
					id: 'markdown',
					status: 'error',
					error: message,
					log: message,
				});
				return {
					compilerId: 'milkdown-preview',
					mainFile,
					status: 'error',
					error: message,
					log: message,
				};
			}
		};
		toolState.current = {
			documents: project?.documents ?? [],
			diagnostics,
			metadata: project?.projectMetadata,
			revision: toolState.current.revision + 1,
			busy: latex.isCompiling || typst.isCompiling || external.isCompiling,
			compileLatex: (mainFile) =>
				latex.compileDocument(
					mainFile,
					project?.projectMetadata?.latexOutputFormat,
				),
			compileTypst: (mainFile) =>
				typst.compileDocument(
					mainFile,
					project?.projectMetadata?.typstOutputFormat,
					project?.projectMetadata?.typstPdfOptions,
				),
			compileExternal: async (compilerId, mainFile) => {
				const provider = typesetterRegistryService.get(compilerId);
				if (!provider) throw new Error(`Configured compiler is unavailable: ${compilerId}`);
				await external.compileDocument(
					compilerId,
					mainFile,
					provider.outputFormats[0]?.id,
				);
			},
			compileMarkdown,
			outputBytes: (source) => {
				if (source === 'latex') {
					return latex.compiledPdf?.byteLength ?? latex.compiledCanvas?.byteLength;
				}
				if (source === 'typst') {
					return typst.compiledPdf?.byteLength ?? typst.compiledCanvas?.byteLength;
				}
				return external.compiledOutput?.byteLength;
			},
		};
	}, [
		diagnostics,
		managed?.binding.repositoryFullName,
		projectId,
		external,
		getSetting,
		latex,
		project?.documents,
		project?.projectMetadata,
		typst,
	]);
	const toolHost = useMemo<Omit<RinspaceAgentToolHost, 'runId'>>(
		() => ({
			projectId,
			isActive: () => mounted.current,
			onWrite: commitScope.record,
			onPatch: receipt => {
				if (mounted.current) setReviews(list => [receipt, ...list]);
			},
			getDocuments: () => toolState.current.documents,
			getDiagnostics: () => toolState.current.diagnostics,
			readOpenFileContent: (fileId) => {
				hostFileEditorService.flush(projectId, fileId);
				return hostFileEditorService.read(projectId, fileId);
			},
			prepareOpenFileEdit: async (fileId) => {
				hostFileEditorService.flush(projectId, fileId);
				if (hostFileEditorService.read(projectId, fileId) !== undefined) {
					await autoSaveService.flushPendingSaves(projectId);
				}
			},
			applyOpenFileEdits: (fileId, expectedContent, edits, origin) =>
				hostFileEditorService.apply(
					projectId,
					fileId,
					expectedContent,
					edits,
					origin,
				).status,
			markOpenFilePersisted: (fileId, content) =>
				editorDraftService.markSaved({ projectId, fileId }, content),
			compileProject: () =>
				compileConfiguredProject({
					getState: () => toolState.current,
					resolveCompiler: (format, compilerId) =>
						typesetterRegistryService.resolve(format, compilerId),
				}),
			renameLinkedDocument: (documentId, expectedPath, path, origin) => {
				let renamed = false;
				changeProject((current) => {
					const document = current.documents?.find((item) => item.id === documentId);
					if (!document || document.name.replace(/^\/+/, '') !== expectedPath) return;
					document.name = `/${path}`;
					renamed = true;
				}, origin);
				return renamed;
			},
			deleteLinkedDocument: (documentId, expectedPath, origin) => {
				let deleted = false;
				changeProject((current) => {
					const index = current.documents?.findIndex((item) => item.id === documentId) ?? -1;
					if (index < 0) return;
					if (current.documents[index].name.replace(/^\/+/, '') !== expectedPath) return;
					current.documents.splice(index, 1);
					if (current.currentDocId === documentId) {
						current.currentDocId = current.documents[0]?.id ?? '';
					}
					deleted = true;
				}, origin);
				return deleted;
			},
			createGitCommit: async (message) => {
				await saveProjectEditorDrafts(projectId);
				const oid = await gitService.commit(projectId, message, null, commitScope.verify);
				commitScope.clear();
				return oid;
			},
			prepareGitPush: () => gitSyncService.preparePush(projectId, secrets),
			pushGitCommits: (preview) =>
				gitSyncService.push(projectId, secrets, preview),
		}),
		[changeProject, commitScope, projectId, secrets],
	);
	useEffect(() => {
		const lifecycle = new AbortController();
		const markPageUnloading = () => {
			pageUnloading.current = true;
		};
		const markPageActive = () => {
			pageUnloading.current = false;
		};
		lifecycleAbort.current = lifecycle;
		mounted.current = true;
		window.addEventListener('beforeunload', markPageUnloading);
		window.addEventListener('pagehide', markPageUnloading);
		window.addEventListener('pageshow', markPageActive);
		return () => {
			window.removeEventListener('beforeunload', markPageUnloading);
			window.removeEventListener('pagehide', markPageUnloading);
			window.removeEventListener('pageshow', markPageActive);
			mounted.current = false;
			lifecycle.abort();
			pendingCreateAbort.current?.abort();
			pendingCreateAbort.current = null;
			if (pageUnloading.current) controllerRef.current?.detach();
			else controllerRef.current?.abort();
			controllerRef.current = null;
			if (lifecycleAbort.current === lifecycle) lifecycleAbort.current = null;
		};
	}, []);
	useEffect(() => {
		if (!managed) return;
		const abort = new AbortController();
		void loadRinspaceAgentConfig(abort.signal)
			.then((next) => {
				if (!next.enabled) throw new Error('琳当前已停用');
				setConfig(next);
			})
			.catch((reason: unknown) => {
				if (!abort.signal.aborted) {
					setError(reason instanceof Error ? reason.message : '琳配置加载失败');
				}
			});
		return () => {
			abort.abort();
		};
	}, [managed, projectId]);

	useEffect(() => {
		if (
			!managed ||
			!actorId ||
			!config ||
			!savedState ||
			restoreStarted.current
		) {
			return;
		}
		restoreStarted.current = true;
		void loadRinspaceAgentRun(savedState.runId, projectId)
			.then((run) => {
				if (!mounted.current) return;
				setBilling(run.billing ?? null);
				restoredBillRun.current = run.id;
				if (!isRinspaceAgentRunResumable(run.status)) {
					archiveConversation(scope, run.id, savedState.messages);
					setError('上一项琳任务已结束，请开始新任务');
					return;
				}
				const restored = RinspaceAgentController.restore(
					run.id,
					config,
					toolHost,
					reconcileRinspaceAgentMessages(
						savedState.messages,
						run.confirmedTurns,
					),
					run.usage,
				);
				if (controllerRef.current) {
					restored.abort();
					return;
				}
				controllerRef.current = restored;
				setController(restored);
				setRestoring(false);
			})
			.catch((reason: unknown) => {
				if (mounted.current) {
					setError(
						reason instanceof Error ? reason.message : '琳任务恢复失败',
					);
				}
			})
			.finally(() => {
				if (mounted.current) setRestoring(false);
			});
	}, [actorId, config, managed, projectId, savedState, scope, toolHost]);

	useEffect(() => controller?.subscribe(setView), [controller]);

	useEffect(() => {
		if (!controller || view?.snapshot.status === undefined) return;
		if (restoredBillRun.current === controller.runId) {
			restoredBillRun.current = null;
			return;
		}
		const abort = new AbortController();
		void loadRinspaceAgentRun(controller.runId, projectId, abort.signal)
			.then((run) => {
				if (abort.signal.aborted) return;
				setBilling(run.billing ?? null);
				setBillingStale(false);
			})
			.catch(() => {
				if (!abort.signal.aborted) setBillingStale(true);
			});
		return () => abort.abort();
	}, [controller, projectId, view?.snapshot.usage.inputTokens, view?.snapshot.usage.outputTokens, view?.snapshot.status]);


	useEffect(() => {
		if (!actorId || !controller || !view) return;
		saveAgentState(actorId, projectId, {
			version: 1,
			runId: controller.runId,
			messages: settledAgentMessages(
				view.snapshot.messages,
				view.snapshot.pendingToolCalls,
			),
			usage: view.snapshot.usage,
			savedAt: Date.now(),
		});
	}, [actorId, controller, projectId, view]);

	const messages = useMemo<AgentMessageView[]>(() => {
		const snapshot = view?.snapshot;
		const source = snapshot?.messages ?? [];
		const resultById = new Map<
			string,
			Extract<AgentMessagePart, { type: 'tool-result' }>
		>();
		const callIds = new Set<string>();
		for (const message of source) {
			for (const part of message.content) {
				if (part.type === 'tool-call') callIds.add(part.toolCallId);
				if (part.type === 'tool-result') resultById.set(part.toolCallId, part);
			}
		}
		const pendingToolCalls = new Set(snapshot?.pendingToolCalls ?? []);
		return source.flatMap((message) => {
			const content = message.content.filter((part) => part.type !== 'tool-result' || !callIds.has(part.toolCallId));
			if (content.length === 0) return [];
			return [{
				id: message.id,
				role: message.role === 'tool' ? 'status' : message.role,
				content: (
					<MessageContent
						message={{ ...message, content }}
						pendingToolCalls={pendingToolCalls}
						resultById={resultById}
					/>
				),
			}];
		});
	}, [view?.snapshot]);

	const running = starting || view?.snapshot.status === 'running';
	const approval = view?.pendingApproval;
	const canSend = config && !reviewing && !restoring && !running && !approval && !stopped;

	const canFollow = Boolean(controller && view?.snapshot.status === 'running' && !approval && !stopped);
	const resolveReview = async (receipt: PatchReceipt, undo: boolean, index?: number) => {
		if (running || startPending.current || reviewLock.current || !reviews.includes(receipt)) return;
		reviewLock.current = true;
		setReviewing(true);
		try {
			if (undo) {
				const release = rinspaceAuthoringActivity.acquire(projectId);
				try {
					const { undoAgentPatch } = await import('./RinspaceAgentTools');
					await undoAgentPatch({ ...toolHost, runId: 'manual-review' }, receipt, index);
				} finally { release(); }
			}
			setReviews(current => current.flatMap(item => {
				if (item !== receipt) return [item];
				if (index === undefined || item.parts.length === 1) return [];
				return [{ ...item, parts: item.parts.filter((_, n) => n !== index) }];
			}));
		} finally {
			reviewLock.current = false;
			setReviewing(false);
		}
	};
	const start = async (kind: 'steer' | 'queue' = 'steer') => {
		const lifecycle = lifecycleAbort.current;
		const draft = prompt;
		const refs = editorContext.implicit ? [...pinned, editorContext.implicit] : pinned;
		const input = withReferences(draft.trim(), refs);
		if (byteSize(input) > 64 * 1024) {
			setError('本条消息和引用超过 64 KiB，请缩短选区或移除部分引用。');
			return;
		}
		if (canFollow && draft.trim()) {
			if (!controller?.supplement(input, kind)) { setError('暂时无法追加，请待当前步骤完成。'); return; }
			setError('');
			setPrompt('');
			editorContext.dismiss(editorContext.current);
			return;
		}
		if (
			!managed ||
			reviewLock.current ||
			!canSend ||
			!draft.trim() ||
			!lifecycle ||
			lifecycle.signal.aborted ||
			startPending.current
		) {
			return;
		}
		startPending.current = true;
		const generation = taskGeneration.current;
		setError('');
		setPrompt('');
		setPendingPrompt(input);
		setStarting(true);
		composerRef.current?.focus();
		let createAbort: AbortController | null = null;
		let submitted = false;
		let releaseActivity: (() => void) | undefined;
		try {
			releaseActivity = rinspaceAuthoringActivity.acquire(projectId);
			let active = controllerRef.current;
			if (!active) {
				createAbort = new AbortController();
				pendingCreateAbort.current = createAbort;
				const created = await RinspaceAgentController.create(
					managed,
					projectId,
					config,
					toolHost,
					[],
					createAbort.signal,
				);
				if (
					createAbort.signal.aborted ||
					lifecycle.signal.aborted ||
					!mounted.current ||
					generation !== taskGeneration.current
				) {
					created.abort();
					return;
				}
				if (controllerRef.current) {
					created.abort();
					active = controllerRef.current;
				} else {
					controllerRef.current = created;
					active = created;
					setBilling(null);
					setBillingStale(false);
					setController(created);
				}
			}
			submitted = true;
			setPendingPrompt(null);
			editorContext.dismiss(editorContext.current);
			try {
				if (mode === 'edit') await active.run(input);
				else await active.run(input, mode);
			} finally {
				if (mounted.current && generation === taskGeneration.current)
					restoreInputs(active.takeUnsent?.() ?? []);
			}
		} catch (reason) {
			if (
				mounted.current &&
				!lifecycle.signal.aborted &&
				generation === taskGeneration.current
			) {
				if (!submitted) setPrompt(current => current || draft);
				setError(reason instanceof Error ? reason.message : '琳任务失败');
			}
		} finally {
			releaseActivity?.();
			if (createAbort && pendingCreateAbort.current === createAbort) {
				pendingCreateAbort.current = null;
			}
			if (
				mounted.current &&
				!lifecycle.signal.aborted &&
				generation === taskGeneration.current
			) {
				startPending.current = false;
				setStarting(false);
			}
		}
	};

	const stop = () => {
		taskGeneration.current += 1;
		startPending.current = false;
		pendingCreateAbort.current?.abort();
		pendingCreateAbort.current = null;
		setStopped(controllerRef.current !== null);
		controllerRef.current?.abort();
		if (pendingPrompt) setPrompt(current => current || splitPrompt(pendingPrompt).text);
		restoreInputs(controllerRef.current?.takeUnsent?.() ?? []);
		setStarting(false);
		composerRef.current?.focus();
	};

	const reset = (continueFrom?: string) => {
		if (restoring || running || approval || startPending.current || reviewLock.current) return;
		if (controller && view) archiveConversation(scope, controller.runId, view.snapshot.messages);
		controllerRef.current?.abort();
		controllerRef.current = null;
		commitScope.clear();
		setHistory(false);
		setPinned([...(prompt.trim() ? pinned : []), ...(continueFrom ? [{ path: '上次对话摘录', text: continueFrom }] : [])]);
		setController(null);
		setView(null);
		setStopped(false);
		setPendingPrompt(null);
		setBilling(null);
		setBillingStale(false);
		setError('');
		if (managed) clearAgentState(managed.identity.actorId, projectId);
		composerRef.current?.focus();
	};

	const runtimeError = !running && !stopped ? view?.snapshot.lastError : undefined;
	const visibleError = error || (runtimeError?.startsWith('Agent runtime exceeded maxIterations')
		? '已达到本任务的最大回合数，请检查结果后开始新任务。'
		: runtimeError);
	const shownMessages: AgentMessageView[] = pendingPrompt === null ? messages : [...messages, {
		id: 'pending-prompt',
		role: 'user',
		content: (
			<div className='rinspace-agent-message-parts'>
				<PromptContent text={pendingPrompt} />
				{!starting && <small>未发送</small>}
			</div>
		),
	}];
	return (
		<section
			className={`rinspace-agent rinspace-cline-embed ui-panel ${collapsed ? 'collapsed' : 'expanded'}`}
			data-role='agent'
			style={rinspaceAgentTheme as React.CSSProperties}
		>
			<div className='ui-panel-header' data-role='agent'>
				<div className='ui-panel-heading'>
					<span className='ui-panel-title'>琳</span>
					<span className='ui-badge' data-variant='label' role='status'>
						{approval ? '等待确认' : starting && !controller ? '正在启动' : running ? '运行中' : stopped ? '已停止' : restoring ? '恢复中' : config ? '就绪' : error ? '连接失败' : '连接中'}
					</span>
				</div>
				<div className='ui-toolbar-actions' data-gap='xs'>
					{!collapsed && <button type="button" className="button secondary" disabled={running || restoring || !!approval}
						aria-pressed={history} onClick={() => setHistory(!history)}>{history ? '返回' : '历史'}</button>}
					<button type='button' className='button secondary' onClick={() => reset()} disabled={restoring || running || Boolean(approval)}>
						新任务
					</button>
					{collapsed && running && (
						<button type='button' className='button secondary' onClick={stop}>
							停止
						</button>
					)}
					<button
						type='button'
						className='ui-icon-button'
						aria-label={collapsed ? '展开琳' : '折叠琳'}
						onClick={() => setCollapsed(!collapsed)}
					>
						{collapsed ? <ChevronUpIcon /> : <ChevronDownIcon />}
					</button>
				</div>
			</div>
			{!collapsed && (
				<div className='ui-panel-content' data-role='agent'>
					{history ? <AgentHistory scope={scope} close={() => setHistory(false)} resume={summary => reset(summary)} /> : <>
					<AgentMessageList empty={<></>} messages={shownMessages} />
					{approval && (
						<AgentApprovalCard
							title='确认 Push'
							description='请核对仓库、分支、远端 HEAD 与待推提交。此确认仅本次有效。'
							detail={<pre>{JSON.stringify(approval.input, null, 2)}</pre>}
							onApprove={() => controller?.respondToApproval(true)}
							onReject={() => controller?.respondToApproval(false)}
						/>
					)}
					{visibleError && <div className='ui-message' data-tone='error'>{visibleError}</div>}
					{stopped && !running && <button type="button" className="button secondary"
						onClick={() => reset(discussion(view?.snapshot.messages ?? []))}>引用已完成的对话继续</button>}
					{!stopped && !!view?.followUps?.length && <div className="lin-queue">{view.followUps.map((item, i) => <div className="lin-pending" key={i}>
						<span>{item.kind === 'steer' ? '下一步补充' : '排队'} · {splitPrompt(item.input).text}</span>
						<button type="button" aria-label="取回消息" onClick={() => {
							restoreInputs([item.input]);
							controller?.removeFollowUp(i);
						}}>取回</button>
					</div>)}</div>}
					<ReviewPanel receipts={reviews} disabled={running || reviewing || !!approval} resolve={resolveReview} />
					<div className='rinspace-agent-composer'>
						<div className="lin-compose-tools">
							<select aria-label="琳的工作方式" value={mode} disabled={running || !!approval}
								onChange={e => setMode(e.target.value as typeof mode)}>
								<option value="ask">提问 · 只读</option><option value="plan">规划 · 只读</option>
								<option value="edit">编辑</option>
							</select>
							<AgentContextBar projectId={projectId} pinned={pinned} onChange={setPinned} editor={editorContext} diagnostics={diagnostics} />
						</div>
						<div className="lin-input-row">
						<textarea
							ref={composerRef}
							className='ui-field-control'
							value={prompt}
							onChange={(event) => setPrompt(event.target.value)}
							onCompositionStart={() => {
								composing.current = true;
							}}
							onCompositionEnd={() => {
								composing.current = false;
							}}
							onKeyDown={(event) => {
								if (
									event.key === 'Enter' &&
									(canSend || canFollow) &&
									!event.repeat &&
									!event.shiftKey &&
									!composing.current &&
									!event.nativeEvent.isComposing &&
									event.nativeEvent.keyCode !== 229
								) {
									event.preventDefault();
									void start(event.altKey ? 'queue' : 'steer');
								}
							}}
							aria-label="给琳的消息" onFocus={() => editorContext.refresh.current()}
							placeholder={canFollow ? '补充要求，Alt + Enter 排队…' : mode === 'ask' ? '询问当前项目…' : mode === 'plan' ? '让琳调查并制定计划…' : '让琳阅读、修改、编译或提交当前项目…'}
							disabled={!config || restoring}
							rows={3}
						/>
						{canFollow && prompt.trim() && <div className="lin-follow">
							<button type="button" className="button secondary" onClick={() => void start()}>补充</button>
							<button type="button" className="button secondary" onClick={() => void start('queue')}>排队</button>
						</div>}
						{running ? (
							<button key='stop' type='button' className='button primary' onClick={stop}>
								停止
							</button>
						) : (
							<button key='send' type='button' className='button primary' onClick={() => void start()} disabled={!canSend || !prompt.trim()}>
								发送
							</button>
						)}
					</div>
					</div>
					<RinspaceAgentBill bill={billing} stale={billingStale} />
					</>}
				</div>
			)}
		</section>
	);
};

export default function RinspaceAgentPanel(props: AgentPanelProps) {
	const actor = props.context.mode === 'managed' ? props.context.identity.actorId : null;
	return <ScopedAgentPanel key={JSON.stringify([actor, props.projectId])} {...props} />;
}
