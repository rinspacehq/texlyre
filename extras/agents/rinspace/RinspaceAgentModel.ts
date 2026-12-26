// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
	AgentMessage,
	AgentModel,
	AgentModelEvent,
	AgentModelFinishReason,
	AgentModelRequest,
} from '@rinspacehq/cline-embed';

import { loadRinspaceSession } from '../../workspace/rinspace/RinspaceSession';
import {
	createRinspaceAgentOperationKey,
	isRinspaceAgentCallId,
	isRinspaceAgentJSONObject,
	isRinspaceAgentToolName,
	RINSPACE_AGENT_MAX_TOOL_CALLS,
	RINSPACE_AGENT_MAX_REPLY_BYTES,
} from './RinspaceAgentProtocol';
import { rinspaceAgentProblem } from './RinspaceAgentProblem';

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

function projectMessage(message: AgentMessage): {
	role: AgentMessage['role'];
	content: Array<Record<string, unknown>>;
} {
	return {
		role: message.role,
		content: message.content.map((part) => {
			switch (part.type) {
				case 'text':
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

export class RinspaceAgentModel implements AgentModel {
	constructor(
		private readonly runId: string,
		private readonly mode: () => 'ask' | 'plan' | 'edit' = () => 'edit',
	) {}

	async *stream(request: AgentModelRequest): AsyncIterable<AgentModelEvent> {
		const session = await loadRinspaceSession(fetch, request.signal);
		const mode = this.mode();
		const projectedRequest = {
			...(mode === 'edit' ? {} : { readOnly: true }),
			systemPrompt: mode === 'edit' ? request.systemPrompt :
				(request.systemPrompt ?? '') + '\n当前只读，不能写入、编译、提交或推送。' +
				(mode === 'plan' ? '请调查后提供可检查的分步计划，等待作者决定。' : '直接回答问题。'),
			messages: request.messages.map(projectMessage),
			tools: request.tools,
		};
		const operationKey = await createRinspaceAgentOperationKey(
			this.runId,
			projectedRequest,
		);
		const body = JSON.stringify({ operationKey, ...projectedRequest });
		if (new TextEncoder().encode(body).byteLength > TURN_LIMIT) {
			throw new Error('Agent turn exceeds the browser request limit');
		}
		let result: Response;
		try {
			result = await fetch(
				`/rinspace/api/editor/v1/agent/runs/${encodeURIComponent(this.runId)}/turns`,
				{
					method: 'POST',
					credentials: 'include',
					cache: 'no-store',
					signal: request.signal,
					headers: {
						Accept: 'application/json',
						'Content-Type': 'application/json',
						'X-Rinspace-CSRF': session.csrfToken,
					},
					body,
				},
			);
		} catch (error) {
			if (request.signal?.aborted) throw error;
			yield retryableTurnFailure('连接琳时网络出错，请稍后再试。');
			return;
		}
		if (result.status >= 500 && result.status <= 599) {
			const problem = await rinspaceAgentProblem(result, 'turn');
			yield retryableTurnFailure(problem.message);
			return;
		}
		if (!result.ok) throw await rinspaceAgentProblem(result, 'turn');
		let rawResponse: unknown;
		try {
			rawResponse = await readBoundedResponse(result);
		} catch (error) {
			if (request.signal?.aborted || !(error instanceof TypeError)) throw error;
			yield retryableTurnFailure('琳的回复中断了，请稍后再试。');
			return;
		}
		const response = requireResponse(rawResponse);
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
