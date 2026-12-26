// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import type { AgentMessage } from '@rinspacehq/cline-embed';
import { PromptContent } from './RinspaceAgentContext';
import { RinspaceAnswer } from './RinspaceAnswer';

type Entry = { id: string; time: number; lines: { role: 'user' | 'assistant'; text: string }[] };

function recent(scope: string): Entry[] {
	try {
		const entries = JSON.parse(sessionStorage.getItem(scope + ':recent') || '[]');
		if (Array.isArray(entries)) return entries.filter(entry => typeof entry?.id === 'string' &&
			Number.isFinite(entry.time) && Array.isArray(entry.lines) && entry.lines.length &&
			entry.lines.every((line: Entry['lines'][number]) =>
				['user', 'assistant'].includes(line?.role) && typeof line.text === 'string'));
	} catch { /* Optional session storage. */ }
	return [];
}

function remember(scope: string, entries: Entry[]) {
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

export function AgentHistory({ scope, close, resume }: {
	scope: string; close: () => void; resume: (summary: string) => void;
}) {
	const [entries, setEntries] = useState(() => recent(scope));
	const [current, select] = useState<Entry>();
	return <div className="lin-history">
		<div className="lin-history-actions"><button type="button" onClick={() => current ? select(undefined) : close()}>
			← {current ? '最近任务' : '当前对话'}</button>
			{current && <button type="button" onClick={() => resume(current.lines.map(l => l.role + ' · ' + l.text).join('\n').slice(-6000))}>引用末段继续</button>}
		</div>
		{current ? current.lines.map((line, i) => <section key={i}>
			<b>{line.role === 'user' ? '我' : '琳'}</b>
			{line.role === 'user' ? <PromptContent text={line.text} /> : <RinspaceAnswer source={line.text} />}
		</section>) : <>
			<small>当前标签页 · 最近 10 项对话摘录</small>
			{!entries.length && <p>暂无已结束的任务</p>}
			{entries.map(entry => <div className="lin-history-row" key={entry.id}>
				<button type="button" onClick={() => select(entry)}>{entry.lines[0].text.slice(0, 60)}<small>{new Date(entry.time).toLocaleString()}</small></button>
				<button type="button" aria-label="移除摘录" onClick={() => {
					const keep = entries.filter(e => e !== entry);
					setEntries(keep);
					remember(scope, keep);
				}}>×</button>
			</div>)}
		</>}
	</div>;
}
