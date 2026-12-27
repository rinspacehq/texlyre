// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useState } from 'react';
import { fileStoreService } from '@/services/FileStoreService';
import { ProofPanel } from './RinspaceProofPanel';
import { diagnosis, type BuildHistory, type BuildReport } from './RinspaceAgentBuild';
import { referencePath } from './RinspaceAgentFiles';
import type { Reference } from './RinspaceAgentPrompt';
import { goToSource } from './RinspaceAgentSourcesModel';

export function BuildPanel({ builds, report, current, projectId, rebuild, disabled }: {
	builds: BuildHistory;
	report: BuildReport;
	current?: Reference;
	projectId: string;
	rebuild: () => Promise<void>;
	disabled: boolean;
}) {
	const [message, show] = useState('');
	const pdf = builds.preview?.pdf;
	const attachPDF = useCallback((anchor: HTMLAnchorElement | null) => {
		if (!anchor || !pdf) return;
		const url = URL.createObjectURL(new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }));
		anchor.href = url;
		return () => URL.revokeObjectURL(url);
	}, [pdf]);
	const jump = async (target: string, line = 1) => {
		try {
			const entry = report.mainFile.replace(/^\/+/, '');
			const relative = target.replace(/^\.?\//, '');
			const files = await fileStoreService.getAllFiles(false, false, false);
			const exact = (path: string) => files.find(file => referencePath(file) === path);
			const file = exact(relative) ?? exact(entry.replace(/[^/]+$/, '') + relative);
			const path = referencePath(file);
			if (!file || !path || !Number.isSafeInteger(line) || line < 1) return show('无法匹配源文件，请从入口查看。');
			if (report !== builds.last || !(await builds.current())) return show('源码已更新。重新编译后可定位。');
			if (!await goToSource(projectId, { path, id: file.id, line })) return show('找不到当前源码。');
			const point = builds.success === report && builds.preview?.locate?.(path, line);
			if (!point) return show(path + ' 第 ' + line + ' 行。当前无可核验的页码。');
			document.dispatchEvent(new CustomEvent('canvas-renderer-navigate', { detail: { page: point.page } }));
			show('第 ' + point.page + ' 页 · 反查 ' + point.file + ' 第 ' + point.line + ' 行');
		} catch { show('来源已变化，请重新编译。'); }
	};
	return <details className="lin-review">
		<summary>{report.mainFile} · {report.status === 'success' ? '编译通过' : '编译失败'} · 版本 {report.version.slice(0, 8)}</summary>
		<small>{report.compilerId === 'milkdown-preview' ? '本地 Markdown 预览' : report.compilerId} · 新增 {report.appeared.length} · 消失 {report.resolved.length}</small>
		<div className="lin-sources">
			<button type="button" className="lin-copy" onClick={() => void jump(report.mainFile)}>源码入口</button>
			{current && <button type="button" className="lin-copy" onClick={() =>
				void jump(current.path, Number(current.location?.match(/\d+/)?.[0]) || 1)}>定位当前章节</button>}
			<button type="button" className="lin-copy" disabled={disabled} onClick={() =>
				void rebuild().catch(() => show('编译未完成，请检查当前项目的编译器和入口。'))}>重新编译</button>
		</div>
		{builds.success && <p>最近成功稿 · {builds.success.version.slice(0, 8)} {pdf &&
			<a ref={attachPDF} download={'preview-' + builds.success.version.slice(0, 8) + '.pdf'}>下载 PDF</a>}</p>}
		<ProofPanel builds={builds} report={report} jump={jump} />
		{report.issues.map((issue, i) => <p key={i}><button type="button" className="lin-copy"
			onClick={() => void jump(issue.file || report.mainFile, issue.line)}>{issue.file || report.mainFile} {issue.line}</button>
			{issue.message}{i === 0 && <small>{diagnosis(issue.message)}</small>}</p>)}
		{!report.issues.length && builds.source?.error && <p>{builds.source.error}</p>}
		{builds.source?.log && <details><summary>编译日志节选</summary><pre>{builds.source.log}</pre></details>}
		{message && <p role="status">{message}</p>}
	</details>;
}
