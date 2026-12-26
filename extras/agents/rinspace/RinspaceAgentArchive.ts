// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AgentMessage } from '@rinspacehq/cline-embed';

export type Entry = { id: string; time: number; lines: { role: 'user' | 'assistant'; text: string }[] };

export function recent(scope: string): Entry[] {
	try {
		const entries = JSON.parse(sessionStorage.getItem(scope + ':recent') || '[]');
		if (Array.isArray(entries)) return entries.filter(entry => typeof entry?.id === 'string' &&
			Number.isFinite(entry.time) && Array.isArray(entry.lines) && entry.lines.length &&
			entry.lines.every((line: Entry['lines'][number]) =>
				['user', 'assistant'].includes(line?.role) && typeof line.text === 'string'));
	} catch { /* Optional session storage. */ }
	return [];
}

export function remember(scope: string, entries: Entry[]) {
	try { sessionStorage.setItem(scope + ':recent', JSON.stringify(entries.slice(0, 10))); }
	catch { /* Never evict an active run to save an archive. */ }
}

// Archive only the discussion. A new task must never masquerade as a previous
// billing run or replay even a single historical tool call.
export function archiveConversation(scope: string, id: string, messages: readonly AgentMessage[]) {
	const lines: Entry['lines'] = [];
	for (const { role, content } of messages) {
		if (role === 'tool') continue;
		const text = content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
		if (text) lines.push({ role, text: text.length > 6000 ? text.slice(0, 6000) + '…' : text });
	}
	if (!lines.length) return;
	const latest = lines.slice(-20);
	while (latest.length > 1 && JSON.stringify(latest).length > 24000) latest.shift();
	remember(scope, [{ id, time: Date.now(), lines: latest }, ...recent(scope).filter(entry => entry.id !== id)]);
}

export function discussion(messages: readonly AgentMessage[]) {
	return messages.flatMap(m => m.content.flatMap(p => p.type === 'text' ? [m.role + ' · ' + p.text] : [])).join('\n').slice(-6000);
}
