// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitiveData } from './RinspaceAgentPrivacy';
import type { AgentMessage, AgentUsage } from '@rinspacehq/cline-embed';
import {
	isRinspaceAgentCallId,
	isRinspaceAgentJSONObject,
	isRinspaceAgentToolName,
} from './RinspaceAgentProtocol';

const MAX_BYTES = 256 * 1024;
const VERSION = 1;

export const emptyAgentUsage = (): AgentUsage => ({
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
});

export interface PersistedRinspaceAgentState {
	version: typeof VERSION;
	runId: string;
	messages: readonly AgentMessage[];
	usage: AgentUsage;
	savedAt: number;
}

function key(actorId: string, projectId: string): string {
	return `rinspace-agent:${encodeURIComponent(actorId)}:${encodeURIComponent(projectId)}`;
}

function isUsage(value: unknown): value is AgentUsage {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const usage = value as Record<string, unknown>;
	for (const field of [
		'inputTokens',
		'outputTokens',
		'cacheReadTokens',
		'cacheWriteTokens',
	]) {
		if (!Number.isSafeInteger(usage[field]) || Number(usage[field]) < 0) {
			return false;
		}
	}
	if (
		usage.reasoningTokenCount !== undefined &&
		(!Number.isSafeInteger(usage.reasoningTokenCount) ||
			Number(usage.reasoningTokenCount) < 0)
	) {
		return false;
	}
	return (
		usage.totalCost === undefined ||
		(typeof usage.totalCost === 'number' &&
			Number.isFinite(usage.totalCost) &&
			usage.totalCost >= 0)
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown, maximum: number): value is string {
	return (
		typeof value === 'string' &&
		value.trim().length > 0 &&
		value.length <= maximum
	);
}

function isMessagePart(
	value: unknown,
	role: AgentMessage['role'],
): value is AgentMessage['content'][number] {
	if (!isRecord(value) || typeof value.type !== 'string') return false;
	switch (value.type) {
		case 'text':
			return role !== 'tool' && typeof value.text === 'string';
		case 'tool-call':
			return (
				role === 'assistant' &&
				isRinspaceAgentCallId(value.toolCallId) &&
				isRinspaceAgentToolName(value.toolName) &&
				isRinspaceAgentJSONObject(value.input) &&
				(value.execution === undefined ||
					value.execution === 'client' ||
					value.execution === 'provider')
			);
		case 'tool-result':
			return (
				role === 'tool' &&
				isRinspaceAgentCallId(value.toolCallId) &&
				isRinspaceAgentToolName(value.toolName) &&
				Object.hasOwn(value, 'output') &&
				(value.isError === undefined || typeof value.isError === 'boolean') &&
				(value.execution === undefined ||
					value.execution === 'client' ||
					value.execution === 'provider')
			);
		default:
			return false;
	}
}

function isMessageHistory(messages: readonly AgentMessage[]): boolean {
	const seen = new Set<string>();
	const pending = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== 'tool' && pending.size > 0) return false;
		for (const part of message.content) {
			if (part.type === 'tool-call') {
				if (seen.has(part.toolCallId)) return false;
				seen.add(part.toolCallId);
				pending.set(part.toolCallId, part.toolName);
			} else if (part.type === 'tool-result') {
				if (pending.get(part.toolCallId) !== part.toolName) return false;
				pending.delete(part.toolCallId);
			}
		}
	}
	return true;
}

function isMessage(value: unknown): value is AgentMessage {
	if (!isRecord(value)) return false;
	const role = value.role;
	if (!['user', 'assistant', 'tool'].includes(String(role))) return false;
	return (
		isIdentifier(value.id, 256) &&
		Array.isArray(value.content) &&
		value.content.length > 0 &&
		value.content.every((part) =>
			isMessagePart(part, role as AgentMessage['role']),
		) &&
		typeof value.createdAt === 'number' &&
		Number.isFinite(value.createdAt)
	);
}

export function settledAgentMessages(
	messages: readonly AgentMessage[],
	pendingToolCalls: readonly string[],
): AgentMessage[] {
	const completed = new Set<string>();
	for (const message of messages) {
		for (const part of message.content) {
			if (part.type === 'tool-result') completed.add(part.toolCallId);
		}
	}
	const pending = new Set(pendingToolCalls);
	return messages
		.map((message) => ({
			...message,
			content: message.content.filter(
				(part) =>
					part.type !== 'tool-call' ||
					(!pending.has(part.toolCallId) && completed.has(part.toolCallId)),
			),
		}))
		.filter((message) => message.content.length > 0);
}

export function loadAgentState(
	actorId: string,
	projectId: string,
): PersistedRinspaceAgentState | null {
	try {
		const raw = sessionStorage.getItem(key(actorId, projectId));
		if (!raw || new TextEncoder().encode(raw).byteLength > MAX_BYTES)
			return null;
		const value = JSON.parse(raw) as Partial<PersistedRinspaceAgentState> & {expiresAt?:number};
		if(sensitiveData(value)||value.expiresAt!==undefined&&(!Number.isFinite(value.expiresAt)||value.expiresAt<=Date.now())){
			sessionStorage.removeItem(key(actorId,projectId));return null;
		}
		if (
			(value.version !== undefined && value.version !== VERSION) ||
			!value.runId?.trim() ||
			value.runId.length > 256 ||
			!Array.isArray(value.messages) ||
			!value.messages.every(isMessage) ||
			!isMessageHistory(value.messages) ||
			typeof value.savedAt !== 'number' ||
			!Number.isFinite(value.savedAt)
		) {
			return null;
		}
		const usage = value.usage ?? emptyAgentUsage();
		if (!isUsage(usage)) return null;
		return {
			version: VERSION,
			runId: value.runId,
			messages: settledAgentMessages(value.messages, []),
			usage,
			savedAt: value.savedAt,
		};
	} catch {
		return null;
	}
}

export function saveAgentState(
	actorId: string,
	projectId: string,
	state: PersistedRinspaceAgentState,
): void {
	try {
		if (sensitiveData(state)) return;
		const raw = JSON.stringify({ ...state, version: VERSION, expiresAt:Date.now()+7*86400000 });
		if (new TextEncoder().encode(raw).byteLength > MAX_BYTES) return;
		sessionStorage.setItem(key(actorId, projectId), raw);
	} catch {
		// Persistence is optional. Cyclic tool output and storage quota failures must
		// never interrupt the editor or evict unrelated project data.
	}
}

export function clearAgentState(actorId: string, projectId: string): void {
	try {
		sessionStorage.removeItem(key(actorId, projectId));
	} catch {
		// Clearing optional recovery data must not interrupt the new task action.
	}
}
