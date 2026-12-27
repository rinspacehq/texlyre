// SPDX-License-Identifier: AGPL-3.0-or-later
import { changedLineCounts, mapUndo, patchReceipt } from '@extras/agents/rinspace/RinspaceAgentReview';
import { applyDocumentTextEdits } from '@src/services/DocumentTextEdits';

test('unchanged lines inside two distant edits are not part of the count', () => {
	const lines = Array.from({length: 100}, (_, index) => String(index));
	const original = lines.join('\n');
	lines[1] = '二';
	lines[98] = '九十九';
	expect(changedLineCounts(original, lines.join('\n'))).toEqual({ additions: 2, deletions: 2 });
	expect(changedLineCounts('', 'one')).toEqual({ additions: 1, deletions: 0 });
});

test('independent reversals preserve human edits between and after separate suggestions', () => {
	const original = 'abc def ghi';
	const edits = [{ from: 0, to: 3, insert: '一' }, { from: 8, to: 11, insert: '三' }];
	const receipt = patchReceipt('1', 'f', 'file', original, applyDocumentTextEdits(original, edits), edits);
	const current = '新 一 def 新 三 末';
	const first = applyDocumentTextEdits(current, mapUndo(receipt, current, receipt.parts.slice(0, 1)));
	expect(first).toBe('新 abc def 新 三 末');
	expect(applyDocumentTextEdits(first, mapUndo(receipt, first, receipt.parts.slice(1)))).toBe('新 abc def 新 ghi 末');
	expect(() => mapUndo(receipt, '一 def 改', receipt.parts)).toThrow('新修改');
});

test('persist inverse ranges by project, never allow an interrupted write to masquerade as confirmed', async () => {
	const { saveReviews, savedReviews, reviewFeedback } = await import('@extras/agents/rinspace/RinspaceAgentReview');
	const edit = { from: 4, to: 7, insert: '二' };
	const entry = patchReceipt('turn', 'f', 'a.md', 'abc def ghi', 'abc 二 ghi', [edit]);
	expect(saveReviews('book-a', [{ ...entry, round: 'round', pending: true }])).toBe(true);
	expect(savedReviews('book-a')[0].pending).toBe(true);
	expect(savedReviews('book-b')).toHaveLength(0);
	saveReviews('book-a', [entry]);
	const restored = savedReviews('book-a')[0];
	const changed = '新 abc 二 ghi 新';
	expect(applyDocumentTextEdits(changed, mapUndo(restored, changed, restored.parts))).toBe('新 abc def ghi 新');
	const feedback = reviewFeedback(restored, 0, '保留作者的符号');
	expect(feedback.prompt).toContain('保留作者的符号');
	expect(JSON.parse(feedback.ref.text)).toEqual({ original: 'def', change: '二', preceding: 'abc ', following: ' ghi' });
	saveReviews('book-a', []);
	expect(savedReviews('book-a')).toEqual([]);
});
