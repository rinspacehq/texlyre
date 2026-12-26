// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import type { PatchReceipt } from './RinspaceAgentReview';

export function ReviewPanel({ receipts, disabled, resolve }: {
	receipts: readonly PatchReceipt[]; disabled: boolean;
	resolve: (receipt: PatchReceipt, undo: boolean, index?: number) => Promise<void>;
}) {
	const [error, setError] = useState('');
	if (!receipts.length) return null;
	const paths = new Set(receipts.map(r => r.path));
	const count = receipts.reduce((total, r) => total + r.parts.length, 0);
	function actions(receipt: PatchReceipt, index?: number) {
		const apply = (undo: boolean) => {
			setError('');
			void resolve(receipt, undo, index).catch(e => setError(e instanceof Error ? e.message : '操作未完成'));
		};
		return <div className="lin-review-actions">
			<button type="button" disabled={disabled} onClick={() => apply(false)}>保留{index === undefined && receipt.parts.length > 1 ? '本次' : ''}</button>
			<button type="button" disabled={disabled} onClick={() => apply(true)}>撤销{index === undefined && receipt.parts.length > 1 ? '本次' : ''}</button>
		</div>;
	}
	return <details className="lin-review">
		<summary>{paths.size} 个文件 · {count} 处已写入</summary>
		{error && <div role="alert">{error}</div>}
		{receipts.map(r => <section key={r.id}>
			<header><b>{r.path}</b>{r.parts.length > 1 && actions(r)}</header>
			{r.parts.map((part, i) => <div key={part.from}>
				<div className="lin-review-head">第 {r.after.slice(0, part.from).split('\n').length} 行{actions(r, i)}</div>
				{part.insert && <pre className="lin-before">− {part.insert}</pre>}
				{part.to > part.from && <pre className="lin-after">+ {r.after.slice(part.from, part.to)}</pre>}
			</div>)}
		</section>)}
	</details>;
}
