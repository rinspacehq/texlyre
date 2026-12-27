// SPDX-License-Identifier: AGPL-3.0-or-later
import { acceptPrefix, suggestions, syntaxAt } from '@extras/agents/rinspace/RinspaceAgentInline';
import { availableActions } from '@extras/agents/rinspace/RinspaceAgentActionsModel';

jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: {} }));
jest.mock('@src/utils/fileUtils', () => ({ isTemporaryFile: () => false, isBinaryFile: () => false }));

test('keeps code, mathematical notation and body suggestions distinct', () => {
	expect(syntaxAt('书.md', '正文 $x')).toEqual({ language: 'Markdown', kind: '公式' });
	expect(syntaxAt('书.md', '正文 $x$')).toMatchObject({ kind: '正文' });
	expect(syntaxAt('书.md', '~~~md\n$x')).toMatchObject({ kind: '代码' });
	expect(syntaxAt('a.tex', '\\begin{equation}\nx')).toMatchObject({ kind: '公式' });
	expect(syntaxAt('a.tex', '\\begin{verbatim}\n\\end{verbatim}\nx')).toMatchObject({ kind: '正文' });
	expect(syntaxAt('a.typ', '= 标题')).toEqual({ language: 'Typst', kind: '正文' });
});

test('only complete candidates can be accepted and Unicode prefixes are atomic', () => {
	expect(suggestions('not JSON')).toEqual([]);
	expect(suggestions('{"suggestions":["A","A",4,"B","C","D"]}')).toEqual(['A', 'B', 'C']);
	expect(acceptPrefix('  next word', 'word')).toBe('  next');
	expect(acceptPrefix('🌿正文', 'word')).toBe('🌿');
	expect(acceptPrefix('首行\n下行', 'line')).toBe('首行\n');
	expect(acceptPrefix(' 首行\n下行', 'all')).toBe(' 首行\n下行');
});

test('actions depend on project facts, available selection, diagnostics and authority', () => {
	const book = { book: true, entry: '目录.md' };
	expect(availableActions(book, undefined, false, true).map(x => x.id)).toEqual(['chapters', 'review', 'plan', 'references']);
	const ids = availableActions(book, '![图](图.png)', true, false).map(x => x.id);
	expect(ids).toEqual(expect.arrayContaining(['fix', 'alt', 'rewrite']));
	expect(availableActions(book, 'x', true, true).some(x => x.mode === 'edit')).toBe(false);
});
