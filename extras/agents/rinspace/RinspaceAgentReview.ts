// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitiveData } from './RinspaceAgentPrivacy';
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
	kind?: 'patch' | 'create' | 'rename' | 'delete';
	previousPath?: string;
	documentId?: string;
	round?: string;
	pending?: boolean;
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

// The inverse ranges and file snapshots stay in this account and project tab.
// Keep pending records distinct. A crash between the host edit and read-back
// must never turn an unverified operation into an automatic undo.
export function savedReviews(scope: string): PatchReceipt[] {
	try {
		const data = JSON.parse(sessionStorage.getItem(scope + ':reviews') || '[]');
		if (!Array.isArray(data) || sensitiveData(data)) return [];
		return data.filter((r: PatchReceipt) =>
			r && [r.id, r.path, r.fileId, r.after].every(v => typeof v === 'string') &&
			[r.previousPath, r.documentId, r.round].every(v => v === undefined || typeof v === 'string') &&
			[undefined, 'patch', 'create', 'delete', 'rename'].includes(r.kind) &&
			(r.kind !== 'rename' || !!r.previousPath) && (r.pending === undefined || typeof r.pending === 'boolean') &&
			Array.isArray(r.parts) && r.parts.length && r.parts.every(p =>
				Number.isSafeInteger(p?.from) && Number.isSafeInteger(p.to) && p.from >= 0 && p.from <= p.to &&
				p.to <= r.after.length && typeof p.insert === 'string'));
	} catch { return []; }
}

export function saveReviews(scope: string, reviews: readonly PatchReceipt[]) {
	try {
		if(sensitiveData(reviews))return false;
		if (reviews.length) sessionStorage.setItem(scope + ':reviews', JSON.stringify(reviews));
		else sessionStorage.removeItem(scope + ':reviews');
		return true;
	} catch { return false; }
}

export function reviewFeedback(receipt: PatchReceipt, index: number, comment: string) {
	const part = receipt.parts[index];
	const line = receipt.after.slice(0, part.from).split('\n').length;
	const quote = JSON.stringify({
		original: part.insert.slice(0, 1800),
		change: receipt.after.slice(part.from, part.to).slice(0, 1800),
		preceding: receipt.after.slice(Math.max(0, part.from - 150), part.from),
		following: receipt.after.slice(part.to, part.to + 150),
	});
	return {
		prompt: '重新核对当前原文，只修订所引用的改动。' + comment.trim(),
		ref: { path: receipt.path, fileId: receipt.fileId, location: '第 ' + line + ' 行', text: quote },
	};
}
