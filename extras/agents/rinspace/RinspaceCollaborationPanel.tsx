// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { gitService } from '@/services/GitService';
import type { HostContext } from '@/workspace/contracts';
import type { RinspaceAgentToolHost, compareReview } from './RinspaceAgentTools';
import type { Reference } from './RinspaceAgentPrompt';
import type { AuditRecord } from './RinspaceAgentAudit';
import { loadSynchronizedAgentBinding } from './RinspaceAgentBinding';
import { lookup } from './RinspaceAgentConnectors';
import { matchesReview, verifyReview, reviewBase, reviewRequest, type Comment, type Pull } from './RinspaceAgentCollaboration';
import { goToSource } from './RinspaceAgentSourcesModel';

type Comparison = Awaited<ReturnType<typeof compareReview>> & { comment: Comment };
export function CollaborationPanel({ context, host, disabled, readOnly, audit, repair, connector }: {
	connector?:boolean;
	context: Extract<HostContext, { mode: 'managed' }>; host: Omit<RinspaceAgentToolHost, 'runId'>;
	disabled: boolean; readOnly: boolean; audit?: AuditRecord; repair: (ref: Reference) => void;
}) {
	const base = reviewBase(context.binding);
	const [number, set] = useState('');
	const [pull, show] = useState<Pull>();
	const [comparison, display] = useState<Comparison>();
	const [notice, report] = useState('');
	const [busy, wait] = useState(false);
	const current = useRef<AbortController | undefined>(undefined);
	useEffect(() => () => current.current?.abort(), []);
	const run = async (comment?: Comment, draft = false) => {
		if (busy || disabled) return;
		const controller = new AbortController();
		current.current?.abort();
		current.current = controller;
		const signal = controller.signal;
		const active = () => !signal.aborted && host.isActive();
		report(''); wait(true); display(undefined);
		if (!comment) show(undefined);
		try {
			const latest = connector ?
				verifyReview(await lookup(context,host.projectId,'gitea.lookup',number,signal) as Pull,context.binding,Number(number)) :
				await reviewRequest(context.binding, Number(number), signal);
			if (!active()) return;
			show(latest);
			if (!comment) return;
			const binding = await loadSynchronizedAgentBinding(context, host.projectId, signal);
			if (!pull || latest.headOid !== pull.headOid || latest.baseOid !== pull.baseOid ||
				!latest.comments.some(c => JSON.stringify(c) === JSON.stringify(comment)) ||
				!matchesReview(latest, comment, binding) ||
				await gitService.getCurrentBranch(host.projectId) !== latest.head ||
				await gitService.getHeadOid(host.projectId) !== latest.headOid)
				throw new Error('评论、分支或提交已变化。');
			const { compareReview } = await import('./RinspaceAgentTools');
			const { path, line } = comment;
			const parts = await compareReview({ ...host, runId: 'review', isActive: active }, path, line, latest.baseOid, latest.headOid);
			if (!active()) return;
			display({ ...parts, comment });
			if (!draft || !parts.safe || readOnly) return;
			if (parts.digest !== comparison?.digest || parts.id !== comparison.id ||
				!await goToSource(host.projectId, { ...parts, path, line }) || !active()) throw new Error('正文已更新。');
			repair({ path, fileId: parts.id, location: 'Gitea #' + latest.number + ' · 第 ' + line + ' 行 · ' + latest.headOid.slice(0, 10),
				text: comment.body });
		} catch {
			if (active()) {
				if (draft || comment) show(undefined);
				report('无法确认当前评论与来源版本，请刷新并核对分支。');
			}
		} finally { if (active()) wait(false); }
	};
	if (!base) return null;
	const evidence = audit?.last ?? audit?.first;
	const link = (path: string, label: string) => <a href={base + path} target="_blank" rel="noreferrer">{label}</a>;
	return <details className="lin-review lin-audit">
		<summary>协作审查</summary>
		{connector && <small>gitea.lookup · 当前仓库 · 仅授权本次读取 · {busy?'正在读取':'未授权'}</small>}
		{busy && <button type="button" onClick={()=>{current.current?.abort(); wait(false); show(undefined); display(undefined);}}>撤销并停止</button>}
		<fieldset disabled={busy || disabled}>
			<input aria-label="合并请求编号" placeholder="合并请求编号" inputMode="numeric" value={number}
				onChange={e => { set(e.target.value); show(undefined); display(undefined); report(''); }} />
			<button type="button" disabled={!!connector && number.length>9 || !/^[1-9]\d{0,14}$/.test(number)} onClick={() => void run()}>读取审查</button>
			{!readOnly && link('/compare', '新建合并请求 ↗')}
			{pull && <>
				<p>#{pull.number} · {pull.title} · {pull.head} → {pull.base}</p>
				<small>{pull.headOid.slice(0, 10)} · {pull.open ? '进行中' : '已关闭'} · 检查 {pull.total ? pull.checks : '暂无结果'}
					{pull.partial && ' · 仅显示部分评论'}</small>
				{pull.comments.map(c => <section key={c.id}>
					<small>{c.reviewer} · {c.path} · {c.line || '旧行'}</small>
					<p>{c.body}</p>
					{c.stale || !pull.sameRepository || !pull.open ? <small>仅供参考</small> :
						<button type="button" onClick={() => void run(c)}>核对本地版本</button>}
					{comparison?.comment.id === c.id && <>
						<pre>目标分支附近{'\n'}{comparison.base}</pre>
						<pre>提议修改{'\n'}{comparison.incoming}</pre>
						<pre>当前正文{'\n'}{comparison.local}</pre>
						{!comparison.safe ? <small>正文有差异，请在 Git 中处理冲突。</small> : !readOnly &&
							<button type="button" onClick={() => void run(c, true)}>转为本地建议</button>}
					</>}
				</section>)}
				{evidence && <button type="button" onClick={() => {
					const text = '本地检查 ' + evidence.version + ' · ' + evidence.status + ' · ' + evidence.note;
					void navigator.clipboard.writeText(text).then(() => report('已复制本地验证记录。'), () => report('无法复制。'));
				}}>复制验证记录</button>}
				{link('/pulls/' + pull.number + '/files', '查看差异并回复 ↗')}
				{link('/pulls/' + pull.number, pull.open && pull.mergeable && !readOnly ? '在 Gitea 核对并合并 ↗' : '查看合并状态 ↗')}
			</>}
		</fieldset>
		{notice && <p role="status">{notice}</p>}
	</details>;
}
