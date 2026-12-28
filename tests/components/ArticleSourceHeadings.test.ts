// SPDX-License-Identifier: AGPL-3.0-or-later
import { EditorState } from '@codemirror/state';
import { articleSourceHeadings } from '@extras/viewers/milkdown/articleSourceHeadings';

const state = (doc: string) => EditorState.create({ doc, extensions: [articleSourceHeadings] });
const paste = (doc: string) => state('').update({
	changes: { from: 0, insert: doc }, userEvent: 'input.paste',
}).newDoc.toString();

test('source edits clamp article headings and keep code and display math literal', () => {
	const examples = '\n\n~~~md\n# code\n~~~\n\n    #### code\n\n$$\n# math\n$$';
	expect(paste('# A\n## B\n### C\n#### D\n##### E\n###### F' + examples))
		.toBe('## A\n## B\n### C\n### D\n### E\n### F' + examples);
	expect(paste('Title\n===\n\n#hash\n\\# escaped')).toBe('Title\n---\n\n#hash\n\\# escaped');
});

test('typing markers preserves cursor and untouched historical headings', () => {
	const before = '# Legacy\n\n';
	let current = state(before);
	for (const insert of ['#', ' ', 'A']) {
		const from = current.doc.length;
		current = current.update({ changes: { from, insert }, selection: { anchor: from + 1 }, userEvent: 'input.type' }).state;
	}
	expect(current.doc.toString()).toBe(before + '## A');
	expect(current.selection.main.head).toBe(current.doc.length);
	expect(state('').update({ changes: { from: 0, insert: before } }).newDoc.toString()).toBe(before);
});
