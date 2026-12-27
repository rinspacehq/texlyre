// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitiveData } from './RinspaceAgentPrivacy';
import type { AgentMessage } from '@rinspacehq/cline-embed';
import { splitPrompt, type Reference } from './RinspaceAgentPrompt';

export type Line = { role: 'user' | 'assistant'; text: string };
export type Entry = {
	id: string; time: number; lines: Line[];
	title?: string; pinned?: boolean; archived?: boolean;
	state?: '已完成' | '等待输入' | '失败' | '已停止';
	base?: string; charged?: string; source?: string;
};
export type Fork = {
	id: string; origin: string; question: boolean; base?: string; target?:string;
	prompt: string; refs: Reference[];
};

export function recent(scope: string): Entry[] {
	try {
		const entries = JSON.parse(sessionStorage.getItem(scope + ':recent') || '[]');
		if (Array.isArray(entries)) return entries.filter(entry => !sensitiveData(entry) && typeof entry?.id === 'string' &&
			Number.isFinite(entry.time) && Array.isArray(entry.lines) && entry.lines.length &&
			['title', 'base', 'charged', 'state', 'source'].every(k => entry[k] === undefined || typeof entry[k] === 'string') &&
			entry.lines.every((line: Line) =>
				['user', 'assistant'].includes(line?.role) && typeof line.text === 'string'));
	} catch { /* Optional session storage. */ }
	return [];
}

export function remember(scope: string, entries: Entry[]) {
	const ordered = entries.slice().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.time - a.time);
	try {
		sessionStorage.setItem(scope + ':recent', JSON.stringify(ordered.filter(e=>!sensitiveData(e)).slice(0, 30)));
		return true;
	} catch { return false; }
}

// Inherit only visible discussion, never approval grants, queued instructions,
// reasoning, tool arguments or executable results.
export function discussionLines(messages: readonly AgentMessage[]): Line[] {
	const lines: Line[] = [];
	for (const { role, content } of messages) {
		if (role === 'tool') continue;
		const text = content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
		if (text) lines.push({ role, text });
	}
	return lines;
}

export function archiveConversation(scope: string, id: string, messages: readonly AgentMessage[],
	data: Pick<Entry, 'state' | 'base' | 'charged' | 'source'> = {}) {
	const lines = discussionLines(messages).slice(-20).map(line => {
		if (line.text.length <= 6000) return line;
		return { ...line, text: splitPrompt(line.text).text.slice(0, 6000) + '…' };
	});
	if (!lines.length) return;
	while (lines.length > 1 && JSON.stringify(lines).length > 24000) lines.shift();
	const entries = recent(scope);
	remember(scope, [{ ...entries.find(e => e.id === id), id, time: Date.now(), lines, ...data },
		...entries.filter(entry => entry.id !== id)]);
}

export function excerpt(lines: readonly Line[]) {
	return lines.map(l => l.role + ' · ' + splitPrompt(l.text).text).join('\n').slice(-6000);
}

export function discussion(messages: readonly AgentMessage[]) {
	return excerpt(discussionLines(messages));
}

export function forkAt(entry: Entry, index: number, question: boolean): Fork {
	const line = entry.lines[index];
	if (!line || (!question && line.role !== 'user')) throw new Error('无法从此处修改请求');
	const previous = entry.lines.slice(0, index + Number(question));
	const context = excerpt(previous);
	const seed = question ? { text: '', refs: [] } : splitPrompt(line.text);
	return {
		id: crypto.randomUUID(), origin: entry.id, base: entry.base, question,
		prompt: seed.text,
		refs: [...seed.refs, ...(context ? [{ path: '分支前的对话摘录', text: context }] : [])],
	};
}
