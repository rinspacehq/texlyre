// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { type Entry, type Fork, excerpt, forkAt, recent, remember } from './RinspaceAgentArchive';
import { splitPrompt } from './RinspaceAgentPrompt';
import { PromptContent } from './RinspaceAgentContext';
import { RinspaceAnswer } from './RinspaceAnswer';

export function AgentHistory({ scope, close, resume, branch, active }: {
	scope: string; close: () => void; resume: (summary: string) => void;
	branch?: (fork: Fork) => void; active?: Entry;
}) {
	const [entries, setEntries] = useState(() => recent(scope));
	const [current, select] = useState<Entry>();
	const [query, search] = useState('');
	const [archived, filter] = useState(false);
	const [rename, edit] = useState<{ id: string; title: string }>();
	const [error, warn] = useState('');
	const change = (entry: Entry, updates?: Partial<Entry>) => {
		const next = entries.flatMap(e => e !== entry ? [e] : updates ? [{ ...e, ...updates }] : []);
		if (!remember(scope, next)) { warn('当前标签页无法保存历史记录'); return; }
		warn('');
		edit(undefined);
		setEntries(recent(scope));
	};
	const matching = entries.filter(entry => Boolean(entry.archived) === archived &&
		[entry.title, ...entry.lines.map(l => l.text)].some(s => s?.toLowerCase().includes(query.trim().toLowerCase())));
	const title = (e: Entry) => e.title || splitPrompt(e.lines[0].text).text.slice(0, 60);
	return <div className="lin-history">
		<div className="lin-history-actions"><button type="button" onClick={() => current ? select(undefined) : close()}>
			← {current ? '最近任务' : '当前对话'}</button>
			{current ? <button type="button" onClick={() => resume(excerpt(current.lines))}>引用末段继续</button> :
				<button type="button" aria-pressed={archived} onClick={() => filter(!archived)}>{archived ? '收件箱' : '已归档'}</button>}
		</div>
		{current ? <>
			<small>{current.state} · {current.base?.slice(0, 10)} {current.charged && ' · ' + current.charged + ' 善功'}</small>
			{current.lines.map((line, i) => <section key={i}>
				<b>{line.role === 'user' ? '我' : '琳'}</b>
				{branch && <>
					{line.role === 'user' && <button type="button" onClick={() => branch(forkAt(current, i, false))}>编辑并分叉</button>}
					<button type="button" onClick={() => branch(forkAt(current, i, true))}>从这里旁问</button>
				</>}
				{line.role === 'user' ? <PromptContent text={line.text} /> : <RinspaceAnswer source={line.text} />}
			</section>)}
		</> : <>
			<input type="search" aria-label="搜索会话" placeholder="搜索会话" value={query} onChange={e => search(e.target.value)} />
			{!archived && active?.lines.length ? <button type="button" onClick={() => select(active)}>当前任务 · {title(active)}</button> : null}
			<small>当前标签页 · 最近 30 项对话摘录</small>
			{error && <p role="alert">{error}</p>}
			{!matching.length && <p>{query ? '没有匹配的会话' : archived ? '暂无归档' : '暂无已结束的任务'}</p>}
			{matching.map(entry => <div className="lin-history-row" key={entry.id}>
				{rename?.id === entry.id ? <form onSubmit={event => {
					event.preventDefault();
					if (rename.title.trim()) change(entry, { title: rename.title.trim() });
				}}>
					<input aria-label="会话名称" autoFocus maxLength={80} value={rename.title}
						onChange={e => edit({ id: entry.id, title: e.target.value })} />
					<button type="submit">保存</button><button type="button" onClick={() => edit(undefined)}>取消</button>
				</form> : <>
					<button type="button" onClick={() => select(entry)}>{entry.pinned && '★ '}{title(entry)}
						<small>{entry.state} · {new Date(entry.time).toLocaleString()}</small>
					</button>
					<details><summary aria-label={'管理 ' + title(entry)}>•••</summary>
						<button type="button" onClick={() => edit({ id: entry.id, title: title(entry) })}>改名</button>
						<button type="button" onClick={() => change(entry, { pinned: !entry.pinned })}>{entry.pinned ? '取消固定' : '固定'}</button>
						<button type="button" onClick={() => change(entry, { archived: !archived })}>{archived ? '移回收件箱' : '归档'}</button>
						<button type="button" onClick={() => change(entry)}>删除摘录</button>
					</details>
				</>}
			</div>)}
		</>}
	</div>;
}
