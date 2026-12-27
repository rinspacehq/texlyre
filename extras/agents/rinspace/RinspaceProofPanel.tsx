// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import type { BuildHistory, BuildReport } from './RinspaceAgentBuild';
import type { Alert, Box, LayoutCheck } from './RinspaceAgentLayout';
import type { renderProof } from './RinspaceAgentProof';

type Page = Awaited<ReturnType<typeof renderProof>>;
const keys = { title: '首页标题', header: '后续页页眉', contents: '当前页目录项' };
export function ProofPanel({ report, builds, jump }: {
	report: BuildReport; builds: BuildHistory; jump: (file:string, line:number) => Promise<void>;
}) {
	const [expected, set] = useState<LayoutCheck>({});
	const [page, show] = useState<Page>();
	const [marks, mark] = useState<Alert[]>([]);
	const [notice, reportError] = useState('');
	const [busy, wait] = useState(false);
	const target = useRef<HTMLCanvasElement>(null);
	const pending = useRef<AbortController | undefined>(undefined);
	const pdf = builds.success === report && builds.preview?.pdf;
	useEffect(() => {
		show(undefined); mark([]); wait(false); reportError('');
		return () => pending.current?.abort();
	}, [report]);
	useEffect(() => {
		const output = target.current;
		if (!output || !page) return;
		output.width = page.canvas.width;
		output.height = page.canvas.height;
		const ctx = output.getContext('2d');
		if (!ctx) return;
		ctx.drawImage(page.canvas, 0, 0);
		ctx.scale(output.width / page.width, output.height / page.height);
		ctx.strokeStyle = '#ad3812';
		ctx.lineWidth = 2;
		for (const item of marks) if (item.box) {
			const { x, y, w, h } = item.box;
			ctx.strokeRect(Math.min(page.width - 12, Math.max(2, x)), Math.min(page.height - 12, Math.max(2, y)),
				Math.min(w, page.width - Math.max(4, x + 2)), Math.min(h, page.height - Math.max(4, y + 2)));
		}
	}, [page, marks]);
	const annotated = (reason: string, box?: Box) => {
		const source = box && page ? builds.preview?.reverse?.(page.page, box.x + box.w / 2, box.y + box.h / 2) : undefined;
		return { reason, box, source };
	};
	const render = async (index: number) => {
		if (!pdf || busy) return;
		const request = new AbortController();
		pending.current = request;
		const stop = setTimeout(() => request.abort(), 15000);
		wait(true); reportError(''); show(undefined); mark([]);
		try {
			const { renderProof } = await import('./RinspaceAgentProof');
			const value = await renderProof(pdf, index, expected, request.signal);
			const fresh = report === builds.last && await builds.current();
			request.signal.throwIfAborted();
			if (!fresh) throw new Error('版本已变化。');
			show(value);
			mark(value.alerts.map(a => {
				const box = a.box;
				const source = box ? builds.preview?.reverse?.(value.page, box.x + box.w / 2, box.y + box.h / 2) : undefined;
				return { ...a, source };
			}));
		} catch { if (pending.current === request) reportError('没有完成此页核对，请检查版本和预览。'); }
		finally {
			clearTimeout(stop);
			if (pending.current === request) { pending.current = undefined; wait(false); }
		}
	};
	const alerts = (list: Alert[]) => list.map(({ reason, source }, i) => <p key={i}>{reason}
		{source && <button type="button" onClick={() => void jump(source.file, source.line)}>{source.file} · {source.line}</button>}</p>);
	return <>
		{alerts(report.layout ?? [])}
		{pdf && <details className="lin-audit">
			<summary>逐页核对</summary>
			<fieldset disabled={busy}>
				{(Object.keys(keys) as (keyof LayoutCheck)[]).map(key =>
					<input key={key} value={expected[key] ?? ''} maxLength={150} aria-label={keys[key]} placeholder={keys[key]}
						onChange={e => set({ ...expected, [key]: e.target.value })} />)}
				<button type="button" onClick={() => void render(page?.page ?? 1)}>检查此页</button>
				{page && <>
					<button type="button" disabled={page.page <= 1} onClick={() => void render(page.page - 1)}>上一页</button>
					<button type="button" disabled={page.page >= page.total} onClick={() => void render(page.page + 1)}>下一页</button>
				</>}
			</fieldset>
			{busy && <button type="button" onClick={() => pending.current?.abort()}>取消检查</button>}
			{notice && <p role="status">{notice}</p>}
			{page && <>
				<p>第 {page.page} / {page.total} 页 · {report.version.slice(0, 10)} · 仅核对文本位置和指定内容</p>
				<canvas style={{ width: '100%', cursor: 'crosshair' }} ref={target} aria-label="标注 PDF 预览"
					onClick={e => {
						const rect = e.currentTarget.getBoundingClientRect();
						const x = (e.clientX - rect.left) / rect.width * page.width;
						const y = (e.clientY - rect.top) / rect.height * page.height;
						if (marks.length < 24) mark([...marks, annotated('人工标记 · 待核对', { x: x-16, y: y-12, w: 32, h: 24 })]);
					}} />
				{alerts(marks)}
				<button type="button" onClick={() => {
					const link = document.createElement('a');
					link.download = report.version.slice(0, 10) + '-p' + page.page + '.png';
					link.href = target.current!.toDataURL('image/png');
					link.click();
				}}>保存标注截图</button>
			</>}
		</details>}
	</>;
}
