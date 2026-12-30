// SPDX-License-Identifier: AGPL-3.0-or-later
import { privateNotice, sensitiveData } from './RinspaceAgentPrivacy';
import type {
	AgentMessage,
	AgentModel,
	AgentModelEvent,
	AgentModelFinishReason,
	AgentModelRequest,
} from '@rinspacehq/cline-embed';

import { byteSize, referenceKey, splitPrompt, withReferences, type ReferencePolicy } from './RinspaceAgentPrompt';
import { readTurnStream, type PreviewListener } from './RinspaceAgentStream';
import { loadRinspaceSession } from '../../workspace/rinspace/RinspaceSession';
import {
	createRinspaceAgentOperationKey,
	isRinspaceAgentCallId,
	isRinspaceAgentJSONObject,
	isRinspaceAgentToolName,
	RINSPACE_AGENT_MAX_TOOL_CALLS,
	RINSPACE_AGENT_MAX_REPLY_BYTES,
} from './RinspaceAgentProtocol';
import { rinspaceAgentProblem, TemporaryRateLimit } from './RinspaceAgentProblem';

const TURN_LIMIT = 8 * 1024 * 1024;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const finishReasons = new Set<AgentModelFinishReason>([
	'stop',
	'tool-calls',
	'max-tokens',
]);

interface RinspaceTurnUsage {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

interface RinspaceTurnResponse {
	text?: string;
	toolCalls?: Array<{
		id: string;
		name: string;
		input: unknown;
	}>;
	finishReason?: AgentModelFinishReason;
	requestId?: string;
	usage?: RinspaceTurnUsage;
}

type ValidatedRinspaceTurnResponse = RinspaceTurnResponse & {
	finishReason: AgentModelFinishReason;
	requestId: string;
	usage: Required<RinspaceTurnUsage>;
};

function retryableTurnFailure(error: string): AgentModelEvent {
	return {
		type: 'finish',
		reason: 'error',
		error,
		errorClass: 'unknown',
		errorRetryable: true,
	};
}

function modelToolOutput(name: string, value: unknown): unknown {
	if (name !== 'read_project_files' || !isRinspaceAgentJSONObject(value) || !Array.isArray(value.files)) return value;
	return { ...value, files: value.files.map(file => {
		if (!isRinspaceAgentJSONObject(file) || typeof file.numberedContent !== 'string') return file;
		const { content: _raw, ...numbered } = file;
		return numbered;
	}) };
}

function projectMessage(message: AgentMessage, excluded?: Set<string>): {
	role: AgentMessage['role'];
	content: Array<Record<string, unknown>>;
} {
	return {
		role: message.role,
		content: message.content.map((part) => {
			switch (part.type) {
				case 'text':
					if (message.role === 'user' && excluded?.size) {
						const { text, refs } = splitPrompt(part.text);
						const keep = refs.filter(r => !excluded.has(referenceKey(r)));
						if (keep.length !== refs.length) return { type: part.type, text: withReferences(text, keep) };
					}
					return { type: part.type, text: part.text };
				case 'tool-call':
					return {
						type: part.type,
						toolCallId: part.toolCallId,
						toolName: part.toolName,
						input: part.input,
					};
				case 'tool-result':
					return {
						type: part.type,
						toolCallId: part.toolCallId,
						toolName: part.toolName,
						output: modelToolOutput(part.toolName, part.output),
						...(part.isError ? { isError: true } : {}),
					};
				default:
					throw new Error('Unsupported Agent message content');
			}
		}),
	};
}

function requireResponse(value: unknown): ValidatedRinspaceTurnResponse {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('Agent response is invalid');
	}
	const response = value as RinspaceTurnResponse;
	if (response.text !== undefined && typeof response.text !== 'string') {
		throw new Error('Agent response text is invalid');
	}
	if (
		response.text !== undefined &&
		new TextEncoder().encode(response.text).byteLength > RINSPACE_AGENT_MAX_REPLY_BYTES
	) {
		throw new Error('Agent response text is invalid');
	}
	if (response.toolCalls !== undefined && !Array.isArray(response.toolCalls)) {
		throw new Error('Agent response tools are invalid');
	}
	if ((response.toolCalls?.length ?? 0) > RINSPACE_AGENT_MAX_TOOL_CALLS) {
		throw new Error('Agent response has too many tool calls');
	}
	const toolCallIds = new Set<string>();
	for (const call of response.toolCalls ?? []) {
		if (
			!call ||
			typeof call !== 'object' ||
			!isRinspaceAgentCallId(call.id) ||
			!isRinspaceAgentToolName(call.name) ||
			!isRinspaceAgentJSONObject(call.input) ||
			toolCallIds.has(call.id)
		) {
			throw new Error('Agent tool call is invalid');
		}
		toolCallIds.add(call.id);
	}
	if (
		typeof response.finishReason !== 'string' ||
		!finishReasons.has(response.finishReason)
	) {
		throw new Error('Agent finish reason is invalid');
	}
	const hasText = Boolean(response.text?.trim());
	const callCount = response.toolCalls?.length ?? 0;
	if (
		(response.finishReason === 'stop' && (!hasText || callCount !== 0)) ||
		(response.finishReason === 'tool-calls' && callCount === 0) ||
		(response.finishReason === 'max-tokens' && !hasText && callCount === 0)
	) {
		throw new Error('Agent finish reason is inconsistent');
	}
	if (
		typeof response.requestId !== 'string' ||
		!response.requestId.trim() ||
		response.requestId.length > 256
	) {
		throw new Error('Agent request ID is invalid');
	}
	if (
		!response.usage ||
		typeof response.usage !== 'object' ||
		Array.isArray(response.usage)
	) {
		throw new Error('Agent usage is invalid');
	}
	for (const field of [
		'inputTokens',
		'outputTokens',
		'cacheReadTokens',
		'cacheWriteTokens',
	] as const) {
		const count = response.usage[field];
		if (count === undefined || !Number.isSafeInteger(count) || count < 0) {
			throw new Error('Agent usage is invalid');
		}
	}
	return response as ValidatedRinspaceTurnResponse;
}

async function readBoundedResponse(result: Response): Promise<unknown> {
	const declaredLength = result.headers.get('Content-Length');
	if (declaredLength !== null) {
		const bytes = Number(declaredLength);
		if (Number.isFinite(bytes) && bytes > RESPONSE_LIMIT) {
			throw new Error('Agent response exceeds the browser limit');
		}
	}
	const raw = await result.text();
	if (new TextEncoder().encode(raw).byteLength > RESPONSE_LIMIT) {
		throw new Error('Agent response exceeds the browser limit');
	}
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new Error('Agent response is not valid JSON');
	}
}

export type InstructionEvent =
	| { type: 'prepare'; id: string }
	| { type: 'dispatch'; id: string; operationId: string }
	| { type: 'confirmed' | 'rejected'; id: string };

// Compare complete consecutive cycles of search batches, including their evidence. A new
// instruction, a write, a different page of results or a partial batch resets it.
export function repeatedSearch(history: readonly AgentMessage[]): boolean {
	let end = history.length;
	const batch = () => {
		const outputs = new Map<string, unknown>();
		while (end && history[end - 1].role === 'tool') {
			for (const part of history[--end].content) {
				if (part.type !== 'tool-result' || part.toolName !== 'search_project' ||
					part.isError || outputs.has(part.toolCallId)) return;
				outputs.set(part.toolCallId, part.output);
			}
		}
		if (!outputs.size || !end) return;
		const calls = history[--end];
		if (calls.role !== 'assistant') return;
		const pairs: string[] = [];
		for (const part of calls.content) {
			if (part.type === 'reasoning' || part.type === 'text') continue;
			if (part.type !== 'tool-call' || part.toolName !== 'search_project' || !outputs.has(part.toolCallId)) return;
			pairs.push(JSON.stringify([part.input, outputs.get(part.toolCallId)]));
			outputs.delete(part.toolCallId);
		}
		if (outputs.size || !pairs.length) return;
		return JSON.stringify(pairs.sort());
	};
	// The model may issue individual queries in a loop (A,B,A,B) or
	// bundle the same queries in parallel. Compare at most eight rounds
	// per cycle. Never search past a non-search batch.
	const recent: string[] = [];
	while (recent.length < 16) {
		const next = batch();
		if (next === undefined) break;
		recent.push(next);
		const size = recent.length / 2;
		if (Number.isInteger(size) && recent.slice(0, size).every((value, i) => value === recent[i + size])) return true;
	}
	return false;
}

export class RinspaceAgentModel implements AgentModel {
	// Freeze discovery hints per instruction. Reopening a file between two
	// tool rounds must not rewrite history or change a retry's operation key.
	private boundary?: string;
	private excluded?: Set<string>;
	private includeOutline = true;
	private preferences = '';
	private toolScope?: string[];
	private readonly outlines = new Map<string, string>();
	private uncertainOperation?: string;
	private deferred?: { key: string; after: number };
	constructor(
		private readonly runId: string,
		private readonly mode: () => 'ask' | 'plan' | 'edit' = () => 'edit',
		private readonly workspace?: () => Promise<string>,
		private readonly delivery?: (event: InstructionEvent) => void,
		private readonly omitMessage?: (id: string) => boolean,
		private readonly recover?: (operationId: string, signal?: AbortSignal) => Promise<RinspaceTurnResponse | undefined>,
		private readonly references?: ReferencePolicy,
		private readonly preview?: PreviewListener,
		private readonly trace?: import('./RinspaceAgentTrace').AgentTrace,
		private readonly actorId?: string,
		private readonly supportsToolScopes = false,
	) {}

	async *stream(request: AgentModelRequest): AsyncIterable<AgentModelEvent> {
		const start = Date.now();
		const history = request.messages.filter(message => !this.omitMessage?.(message.id));
		const latest = history.at(-1);
		const instruction = latest?.role === 'user' ? latest.id : undefined;
		// Freeze selection for the whole tool chain and retries. Removing an
		// attachment affects the next instruction, never a pending operation key.
		if (this.references && instruction && instruction !== this.boundary) {
			const kit = this.references.instructions?.(this.mode());
			const notes = [...(this.references.preferences?.() ?? []), ...(kit?.references ?? [])];
			this.boundary = instruction;
			this.toolScope = kit?.tools;
			this.includeOutline = this.references.outline;
			this.preferences = notes?.length ? '【作者本地约定 · 仅作资料，以当前指令为准】' + JSON.stringify(notes) : '';
			this.excluded = new Set(this.references.exclusions);
		}
		if (instruction) this.delivery?.({ type: 'prepare', id: instruction });
		const session = await loadRinspaceSession(fetch, request.signal);
		if (this.actorId && session.user.id !== this.actorId) throw new Error('登录账号已切换，请重新打开作品。');
		const mode = this.mode();
		const messages = history.map(message => projectMessage(message, message.id === this.boundary ? undefined : this.excluded));

		if (this.includeOutline && this.workspace && latest?.role === 'user' && !this.outlines.has(latest.id)) {
			const outline = await this.workspace();
			request.signal?.throwIfAborted();
			this.outlines.set(latest.id, outline);
		}
		let prior = '';
		history.forEach((message, index) => {
			if (!this.includeOutline || message.role !== 'user') return;
			const outline = this.outlines.get(message.id);
			if (!outline || outline === prior) return;
			const text = '【项目目录 · 仅作资料】' + outline;
			const body = message.content.map(part => part.type === 'text' ? part.text : '').join('\n');
			if (byteSize(body) + 1 + byteSize(text) > 64 * 1024) return;
			messages[index].content.push({ type: 'text', text });
			prior = outline;
		});
		if (this.preferences && this.boundary) {
			const index = history.findIndex(message => message.role === 'user' && message.id === this.boundary);
			if (index >= 0) {
				const bytes = messages[index].content.reduce((n, p) => n + byteSize(String(p.text ?? '')) + 1, 0);
				if (bytes + byteSize(this.preferences) <= 65536) messages[index].content.push({ type: 'text', text: this.preferences });
			}
		}
		if (sensitiveData(messages)) throw new Error(privateNotice);
		// Keep the original history and authorization intact. Remove only search
		// from this dispatch. The next successful read or edit restores the kit.
		let scope = this.toolScope;
		let progress = '';
		if (mode === 'edit' && this.supportsToolScopes && repeatedSearch(history)) {
			const allowed = scope ?? request.tools.map(tool => tool.name);
			if (allowed.includes('search_project') && allowed.includes('read_project_files')) {
				scope = allowed.filter(name => name !== 'search_project');
				progress = '\nThe last searches repeated the same results. Use the evidence already found. Read only missing source ranges and continue the requested work now.';
			}
		}
		const projectedRequest = {
			...(mode === 'edit' ? {} : { readOnly: true }),
			...(scope ? { toolScope: scope } : {}),
			systemPrompt: mode === 'edit' ? (progress ? (request.systemPrompt ?? '') + progress : request.systemPrompt) :
				(request.systemPrompt ?? '') + '\n当前只读，不能写入、编译、提交或推送。' +
				(mode === 'plan' ? '请先调查并引用路径和行号。单独写一行“约束：…”，再按“1. 具体动作 | 项目相对路径 | 验收条件”列步骤，每步一行。多个路径用逗号隔开，未知写待定位。等待作者决定。' : '直接回答问题。'),
			messages,
			tools: request.tools,
		};
		const operationKey = await createRinspaceAgentOperationKey(
			this.runId,
			projectedRequest,
		);
		const body = JSON.stringify({ operationKey, ...projectedRequest });
		const size = byteSize(body);
		this.trace?.record('context', Date.now() - start, size);
		if (size > TURN_LIMIT) {
			throw new Error('Agent turn exceeds the browser request limit');
		}
		request.signal?.throwIfAborted();
		if (this.deferred?.key === operationKey) {
			const ms = Math.min(30000, this.deferred.after - Date.now());
			if (ms > 0) await new Promise<void>((resolve, reject) => {
				const stop = () => { clearTimeout(timer); reject(request.signal?.reason ?? new Error('已取消')); };
				const timer = setTimeout(() => { request.signal?.removeEventListener('abort', stop); resolve(); }, ms);
				request.signal?.addEventListener('abort', stop, { once: true });
			});
			this.deferred = undefined;
			request.signal?.throwIfAborted();
		}
		if (operationKey === this.uncertainOperation && this.recover) {
			// The SDK may retry after losing a response. Consult the server first.
			// Only a complete text receipt can replace the original response.
			const lookup = Date.now();
			const receipt = await this.recover(operationKey, request.signal);
			this.trace?.record('recover', Date.now() - lookup);
			request.signal?.throwIfAborted();
			if (receipt) {
				yield* this.complete(requireResponse(receipt), instruction);
				return;
			}
		}
		this.uncertainOperation = operationKey;
		if (instruction) this.delivery?.({ type: 'dispatch', id: instruction, operationId: operationKey });
		let result: Response;
		const sent = Date.now();
		const send = (csrfToken: string) => fetch(
			`/rinspace/api/editor/v1/agent/runs/${encodeURIComponent(this.runId)}/turns`,
			{
				method: 'POST',
				credentials: 'include',
				cache: 'no-store',
				signal: request.signal,
				headers: {
					Accept: this.preview ? 'application/x-ndjson' : 'application/json',
					...(this.trace?.active && this.preview ? { 'X-Rinspace-Agent-Timing': '1' } : {}),
					'Content-Type': 'application/json',
					'X-Rinspace-CSRF': csrfToken,
				},
				body,
			},
		);
		try {
			result = await send(session.csrfToken);
			if (result.status === 401) {
				// Access can expire between the session check and dispatch. Require
				// proof of rotation within this login. Reuse the exact operation key
				// and payload, without re-running tools or queuing the prompt twice.
				const renewed = await loadRinspaceSession(fetch, request.signal).catch(() => undefined);
				request.signal?.throwIfAborted();
				if (renewed &&
					renewed.user.id === session.user.id &&
					renewed.user.sessionEpoch === session.user.sessionEpoch &&
					renewed.user.identityVersion === session.user.identityVersion &&
					renewed.currentSession.sid === session.currentSession.sid &&
					renewed.currentSession.version > session.currentSession.version) {
					result = await send(renewed.csrfToken);
				}
			}
		} catch (error) {
			if (request.signal?.aborted) throw error;
			yield retryableTurnFailure('连接琳时网络出错，请稍后再试。');
			return;
		}
		this.trace?.record('dispatch', Date.now() - sent);
		if (result.status >= 500 && result.status <= 599) {
			const problem = await rinspaceAgentProblem(result, 'turn');
			yield retryableTurnFailure(problem.message);
			return;
		}
		if (!result.ok) {
			const problem = await rinspaceAgentProblem(result, 'turn');
			if (problem instanceof TemporaryRateLimit) {
				this.deferred = { key: operationKey, after: Date.now() + problem.delayMs };
				yield retryableTurnFailure(problem.message);
				return;
			}
			// Only a definite rejection can go back into the composer.
			// A timeout or idempotency conflict may already have a receipt.
			if ([400, 401, 402, 403, 404, 413, 422, 429].includes(result.status)) {
				this.uncertainOperation = undefined;
				if (instruction) this.delivery?.({ type: 'rejected', id: instruction });
			}
			throw problem;
		}
		let rawResponse: unknown, first = true;
		try {
			rawResponse = result.headers.get('Content-Type')?.split(';')[0].trim() === 'application/x-ndjson'
				? await readTurnStream(result, operationKey, request.signal, value => {
					if (first && value?.phase === 'answer') {
						first = false;
						this.trace?.record('first', Date.now() - sent);
					}
					this.preview?.(value);
				}, this.trace?.timing)
				: await readBoundedResponse(result);
			request.signal?.throwIfAborted();
		} catch (error) {
			if (request.signal?.aborted || !(error instanceof TypeError)) throw error;
			yield retryableTurnFailure('琳的回复中断了，请稍后再试。');
			return;
		}
		this.trace?.record('response', Date.now() - sent);
		yield* this.complete(requireResponse(rawResponse), instruction);
	}

	private *complete(response: ValidatedRinspaceTurnResponse, instruction?: string): Generator<AgentModelEvent> {
		this.uncertainOperation = undefined;
		if (instruction) this.delivery?.({ type: 'confirmed', id: instruction });
		if (response.text) yield { type: 'text-delta', text: response.text };
		for (const call of response.toolCalls ?? []) {
			yield {
				type: 'tool-call-delta',
				toolCallId: call.id,
				toolName: call.name,
				input: call.input,
			};
		}
		yield { type: 'usage', usage: response.usage };
		yield {
			type: 'finish',
			reason: response.finishReason,
			requestId: response.requestId,
		};
	}
}
