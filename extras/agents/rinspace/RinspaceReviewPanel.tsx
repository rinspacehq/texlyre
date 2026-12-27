// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import type { PatchReceipt } from './RinspaceAgentReview';

export function ReviewPanel({ receipts, disabled, resolve, comment }: {
	receipts: readonly PatchReceipt[]; disabled: boolean;
	resolve: (receipt: PatchReceipt, undo: boolean, index?: number) => Promise<void>;
	comment?: (receipt: PatchReceipt, index: number, text: string) => void;
}) {
	const [error, setError] = useState('');
	const [note, write] = useState<{ receipt: PatchReceipt; index: number; text: string }>();
	if (!receipts.length) return null;
	const paths = new Set(receipts.map(r => r.path));
	const count = receipts.reduce((total, r) => total + (r.pending ? 0 : r.parts.length), 0);
	const rounds = new Map<string, PatchReceipt[]>();
	for (const receipt of receipts) {
		const id = receipt.round || receipt.id;
		if (!rounds.has(id)) rounds.set(id, []);
		rounds.get(id)!.push(receipt);
	}
	const apply = async (items: PatchReceipt[], undo: boolean, index?: number) => {
		setError('');
		for (const receipt of items) {
			try { await resolve(receipt, undo, index); }
			catch (e) {
				setError(receipt.path + ' · ' + (e instanceof Error ? e.message : '操作未完成'));
				return;
			}
		}
	};
	function actions(receipt: PatchReceipt, index?: number) {
		return <div className="lin-review-actions">
			<button type="button" disabled={disabled} onClick={() => void apply([receipt], false, index)}>
				{receipt.pending ? '移除记录' : index === undefined && receipt.parts.length > 1 ? '保留本次' : '保留'}</button>
			{!receipt.pending && <button type="button" disabled={disabled} onClick={() => void apply([receipt], true, index)}>
				撤销{index === undefined && receipt.parts.length > 1 ? '本次' : ''}</button>}
			{!receipt.pending && comment && index !== undefined && <button type="button" disabled={disabled}
				onClick={() => write({ receipt, index, text: '' })}>批注</button>}
		</div>;
	}
	return <details className="lin-review" data-lin-changes="">
		<summary>{paths.size} 个文件 · {count} 处已写入{receipts.some(r => r.pending) && ' · 有待核对项'}</summary>
		{error && <div role="alert">{error}</div>}
		{Array.from(rounds, ([id, items], round) => <section key={id}>
			<header><b>琳 · {round ? '较早的改动 ' + round : '最近改动'}</b>
				{items.length > 1 && <button type="button" disabled={disabled || items.some(item => item.pending)}
					onClick={() => void apply(items, true)}>撤销这一轮</button>}
			</header>
			{items.map(r => <section key={r.id}>
				<header><b>{r.previousPath && r.previousPath + ' → '}{r.path}</b>
					{(r.pending || r.kind || r.parts.length > 1) && actions(r)}</header>
				{r.pending ? <small>写入未确认，请核对原文。</small> :
					r.kind && r.kind !== 'patch' ? <small>{{ create: '新建文件', rename: '重命名', delete: '删除文件' }[r.kind]}</small> :
					r.parts.map((part, i) => <div key={part.from}>
						<div className="lin-review-head">第 {r.after.slice(0, part.from).split('\n').length} 行{actions(r, i)}</div>
						{part.insert && <pre className="lin-before">− {part.insert}</pre>}
						{part.to > part.from && <pre className="lin-after">+ {r.after.slice(part.from, part.to)}</pre>}
						{note?.receipt === r && note.index === i && <form onSubmit={e => {
							e.preventDefault();
							if (note.text.trim()) { comment?.(r, i, note.text); write(undefined); }
						}}>
							<textarea rows={2} aria-label="修改意见" autoFocus value={note.text} maxLength={1600}
								onChange={e => write({ ...note, text: e.target.value })} />
							<button type="submit" disabled={!note.text.trim() || disabled}>引用到输入框</button>
							<button type="button" onClick={() => write(undefined)}>取消</button>
						</form>}
					</div>)}
			</section>)}
		</section>)}
	</details>;
}
