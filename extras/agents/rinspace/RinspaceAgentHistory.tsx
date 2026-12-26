// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { type Entry, recent, remember } from './RinspaceAgentArchive';
import { PromptContent } from './RinspaceAgentContext';
import { RinspaceAnswer } from './RinspaceAnswer';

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
