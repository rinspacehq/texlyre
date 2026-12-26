// SPDX-License-Identifier: AGPL-3.0-or-later
import { diff } from '@codemirror/merge';
import type { DocumentTextEdit } from '@/services/DocumentTextEdits';

export function changedLineCounts(before: string, after: string) {
	// Encode each line as one token so unchanged lines between edits stay unchanged.
	// Git comparisons are bounded to 32 KiB across both sides.
	const ids = new Map<string, string>();
	const encode = (s: string) => s ? s.split('\n').map(line => {
		if (!ids.has(line)) ids.set(line, String.fromCharCode(ids.size + 1));
		return ids.get(line);
	}).join('') : '';
	let additions = 0, deletions = 0;
	for (const c of diff(encode(before), encode(after), { scanLimit: 1000 })) {
		additions += c.toB - c.fromB;
		deletions += c.toA - c.fromA;
	}
	return { additions, deletions };
}

export interface PatchReceipt {
	id: string;
	fileId: string;
	path: string;
	after: string;
	parts: DocumentTextEdit[];
}

// Reverse only actual host edit ranges. These local snapshots stay outside
// model messages, tool receipts and billing keys.
export function patchReceipt(id: string, fileId: string, path: string, before: string, after: string,
	edits: readonly DocumentTextEdit[]): PatchReceipt {
	const parts: DocumentTextEdit[] = [];
	let delta = 0;
	for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
		const from = edit.from + delta;
		const previous = before.slice(edit.from, edit.to);
		delta += edit.insert.length - previous.length;
		if (previous === edit.insert) continue;
		const last = parts.at(-1);
		if (last && last.to === from) {
			parts[parts.length - 1] = { from: last.from, to: from + edit.insert.length, insert: last.insert + previous };
		} else parts.push({ from, to: from + edit.insert.length, insert: previous });
	}
	return { id, fileId, path, after, parts };
}

export function mapUndo(receipt: PatchReceipt, current: string, parts: readonly DocumentTextEdit[]) {
	const changes = diff(receipt.after, current, { scanLimit: 1000 });
	const conflict = () => { throw new Error('原处已有新修改，请重新核对正文。'); };
	return parts.map(({ from, to, insert }) => {
		let shift = 0;
		for (const c of changes) {
			if (from === to && c.fromA <= from && c.toA >= to) conflict();
			if (c.toA <= from) shift += (c.toB - c.fromB) - (c.toA - c.fromA);
			else if (c.fromA < to) conflict();
		}
		if (current.slice(from + shift, to + shift) !== receipt.after.slice(from, to)) conflict();
		return { from: from + shift, to: to + shift, insert };
	});
}
