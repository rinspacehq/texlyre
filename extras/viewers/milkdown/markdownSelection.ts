// SPDX-License-Identifier: AGPL-3.0-or-later
import type { EditorState } from '@milkdown/kit/prose/state';
import type { Node } from '@milkdown/kit/prose/model';

type Snippet = { text: string; location: string };
const previous = new WeakMap<EditorState, Snippet>();

function point(markdown: string, end: number) {
	const prefix = markdown.slice(0, end);
	return (prefix.split('\n').length) + ':' + (end - prefix.lastIndexOf('\n'));
}

// Use a disposable transaction. Never dispatch it, touch the editor selection,
// write into collaboration history or search for the first matching substring.
function exactSelection(state: EditorState, serialize: (node: Node) => string) {
	const { doc, selection: { $from, $to, from, to } } = state;
	if (!$from.parent.inlineContent || !$to.parent.inlineContent || doc.content.size > 512 * 1024) return;
	const source = serialize(doc);
	const start = '\uE000', end = '\uE001';
	if (source.includes(start) || source.includes(end)) return;
	const copy = state.tr
		.insert(to, state.schema.text(end, $to.nodeBefore?.marks))
		.insert(from, state.schema.text(start, $from.nodeAfter?.marks));
	const marked = serialize(copy.doc);
	const left = marked.indexOf(start), right = marked.indexOf(end);
	if (left < 0 || right <= left + 1) return;
	// In a link, formula or table a serializer may reformat the surrounding
	// Markdown. Never claim exact offsets if the document changed at all.
	if (marked.replace(start, '').replace(end, '') !== source) return;
	return {
		text: source.slice(left, right - 1),
		location: point(source, left) + '–' + point(source, right - 1),
	};
}

export function markdownSelection(state: EditorState, serialize: (node: Node) => string): Snippet | undefined {
	const { doc, selection } = state;
	if (selection.empty) return;
	const cached = previous.get(state);
	if (cached) return cached;
	let result: Snippet | undefined;
	try {
		result = exactSelection(state, serialize);
	} catch { /* An atom or a constrained node may not admit text markers. */ }
	if (!result) {
		const text = serialize(doc.type.create(null, selection.content().content)).trimEnd();
		if (!text) return;
		const start = selection.$from.index(0) + 1;
		const end = Math.max(start, selection.$to.index(0) + (selection.$to.depth === 0 ? 0 : 1));
		result = { text, location: start === end ? '第 ' + start + ' 段' : '第 ' + start + '–' + end + ' 段' };
	}
	previous.set(state, result);
	return result;
}
