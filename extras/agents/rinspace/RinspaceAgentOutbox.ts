// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitiveData } from './RinspaceAgentPrivacy';
import type { AgentMode } from './RinspaceAgentRuntime';
import { byteSize, splitPrompt, withReferences } from './RinspaceAgentPrompt';

export interface FollowUp {
	id: string;
	runId: string;
	kind: 'steer' | 'queue';
	mode?: AgentMode;
	input: string;
	operationId?: string;
}

// Taking an item out of the SDK's queue is not a delivery receipt. Persist
// before clearing the composer. Restored records are never auto-submitted.
export type QueueAction = 'earlier' | 'later' | 'steer' | 'remove' | { text: string };

export function reviseQueue(items: readonly FollowUp[], id: string, action: QueueAction): FollowUp[] | undefined {
	const index = items.findIndex(item => item.id === id);
	const item = items[index];
	if (!item || item.operationId) return;
	const next = items.slice();
	if (typeof action === 'object') {
		const input = withReferences(action.text.trim(), splitPrompt(item.input).refs);
		if (sensitiveData(input) || !action.text.trim() || byteSize(input) > 65536) return;
		next[index] = { ...item, input };
	} else if (action === 'remove') {
		next.splice(index, 1);
	} else if (action === 'steer') {
		next[index] = { ...item, kind: 'steer' };
	} else {
		const step = action === 'earlier' ? -1 : 1;
		let target = index + step;
		while (next[target] && (next[target].operationId || next[target].kind !== item.kind ||
			next[target].runId !== item.runId)) target += step;
		if (!next[target]) return;
		[next[index], next[target]] = [next[target], item];
	}
	return next;
}

export class AgentOutbox {
	private readonly key: string;
	private readonly items = new Map<string, FollowUp>();

	constructor(scope: string) {
		this.key = scope + ':outbox';
		try {
			const saved = JSON.parse(sessionStorage.getItem(this.key) || '[]');
			if (!Array.isArray(saved)) return;
			for (const item of saved) {
				if (sensitiveData(item) || typeof item?.id !== 'string' || typeof item.runId !== 'string' ||
					typeof item.input !== 'string' || byteSize(item.input) > 65536 ||
					!['queue', 'steer'].includes(item.kind) ||
					(item.mode !== undefined && !['ask', 'plan', 'edit'].includes(item.mode)) ||
					(item.operationId !== undefined && typeof item.operationId !== 'string')) continue;
				this.items.set(item.id, item);
			}
		} catch { /* Session storage may be unavailable. */ }
	}

	all(): FollowUp[] { return Array.from(this.items.values()); }

	save(items: readonly FollowUp[]) {
		for (const item of items) this.items.set(item.id, item);
		this.persist();
	}

	replace(previous: readonly FollowUp[], revised: readonly FollowUp[]) {
		const ids = new Set(previous.map(item => item.id));
		const rest = this.all().filter(item => !ids.has(item.id));
		this.items.clear();
		this.save([...rest, ...revised]);
	}

	remove(items: readonly FollowUp[]) {
		if (!items.length) return;
		for (const item of items) this.items.delete(item.id);
		this.persist();
	}

	confirm(runId: string, turns: readonly { operationId: string }[]) {
		const confirmed = new Set(turns.map(turn => turn.operationId));
		this.remove(this.all().filter(m => m.runId === runId && m.operationId && confirmed.has(m.operationId)));
	}

	private persist() {
		try {
			if(sensitiveData(this.all()))return;
			if (this.items.size) sessionStorage.setItem(this.key, JSON.stringify(this.all()));
			else sessionStorage.removeItem(this.key);
		} catch { /* Keep messages recoverable in the current tab. */ }
	}
}
