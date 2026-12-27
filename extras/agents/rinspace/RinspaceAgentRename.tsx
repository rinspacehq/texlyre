// SPDX-License-Identifier: AGPL-3.0-or-later
import { useRef, useState } from 'react';
import type { RenameMode, RenameProposal } from './RinspaceAgentRefactor';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';

export function AgentRename({ host, disabled, acquire, initial }: {
	initial?: string;
	host: Omit<RinspaceAgentToolHost, 'runId'>; disabled: boolean;
	acquire: () => (() => void) | undefined;
}) {
	const [mode, choose] = useState<RenameMode>('symbol');
	const [from, before] = useState(initial ?? '');
	const [to, after] = useState('');
	const [preview, show] = useState<RenameProposal>();
	const [busy, working] = useState(false);
	const [notice, report] = useState('');
	const lock = useRef(false);
	const run = async () => {
		if (disabled || lock.current) return;
		const release = acquire();
		if (!release) return;
		lock.current = true;
		working(true);
		report('');
		try {
			const { prepareRename, applyRename } = await import('./RinspaceAgentTools');
			const task = { ...host, runId: crypto.randomUUID() };
			if (!preview) { show(await prepareRename(task, mode, from, to)); return; }
			const { completed, remaining } = await applyRename(task, mode, from, to, preview);
			report('已修改 ' + (completed.map(item => item.path).join('、') || '0 个文件') +
				(remaining.length ? '。待核对 ' + remaining.map(item => item.path).join('、') : ''));
			show(undefined);
		} catch (e) {
			show(undefined);
			report(e instanceof Error ? e.message : '批量修改暂不可用');
		} finally {
			release();
			working(false);
			lock.current = false;
		}
	};
	return <details className="lin-rename" open={initial ? true : undefined}>
		<summary>批量改名</summary>
		<fieldset disabled={busy || disabled} onChange={() => { show(undefined); report(''); }}>
			<select aria-label="改名类型" value={mode} onChange={e => choose(e.target.value as RenameMode)}>
				<option value="symbol">标签和交叉引用</option><option value="term">术语</option><option value="file">文件和路径</option>
			</select>
			<input aria-label="原名称" placeholder="原名称" value={from} maxLength={256} onChange={e => before(e.target.value)} />
			<input autoFocus={!!initial} aria-label="新名称" placeholder="新名称" value={to} maxLength={256} onChange={e => after(e.target.value)} />
		</fieldset>
		{preview?.items.map(item => <p key={item.path}>{item.path} · {item.newPath ?? item.edits.map(e => '第 ' + e.startLine + ' 行').join('、')}</p>)}
		{preview?.problems.map(problem => <p key={problem}>{problem}</p>)}
		{notice && <p role="status">{notice}</p>}
		<button type="button" disabled={busy || disabled || !from || !to || !!preview?.problems.length}
			onClick={() => void run()}>{busy ? '处理中' : preview ? '应用以上修改' : '预览范围'}</button>
	</details>;
}
