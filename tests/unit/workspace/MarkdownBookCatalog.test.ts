// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseMarkdownBookCatalog, serializeMarkdownBookCatalog, moveMarkdownChapter, indentMarkdownChapter } from '@extras/viewers/milkdown/MarkdownBookCatalog';

const files = new Set(['intro.md', 'chapters/first.md', 'chapters/child.md', 'end.md']);
const source = '# 中文数学书\n\n- intro.md\n- chapters/first.md\n  - chapters/child.md\n- end.md\n';

it('round-trips the existing Renderer format and preserves paths when moving a subtree', () => {
	const catalog = parseMarkdownBookCatalog(source, files);
	expect(serializeMarkdownBookCatalog(catalog)).toBe(source);
	const moved = moveMarkdownChapter(catalog, 1, 1);
	expect(moved.chapters.map(value => value.path)).toEqual(['intro.md', 'end.md', 'chapters/first.md', 'chapters/child.md']);
	expect(moved.chapters.map(value => value.level)).toEqual([1, 1, 1, 2]);
	expect(moveMarkdownChapter(moved, 2, -1)).toEqual(catalog);
});

it('changes a subtree level while rejecting skipped levels and hidden or missing files', () => {
	const catalog = parseMarkdownBookCatalog(source, files);
	expect(indentMarkdownChapter(catalog, 1, 1).chapters.map(value => value.level)).toEqual([1, 2, 3, 1]);
	for (const invalid of ['- missing.md', '- ../secret.md', '- .hidden.md', '- main.md', '- intro.md\n- intro.md', '  - intro.md', '- intro.md\n    - end.md', '# Only a title', '- intro.md\nProse'])
		expect(() => parseMarkdownBookCatalog(invalid, files)).toThrow();
	expect(() => indentMarkdownChapter(catalog, 0, 1)).toThrow();
});
