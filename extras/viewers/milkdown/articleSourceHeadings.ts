// SPDX-License-Identifier: AGPL-3.0-or-later
import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { EditorState, type ChangeSpec } from '@codemirror/state';

// Normalize the marker in the same undo step as the edit. Do not rewrite
// existing documents when opening a project, restoring history or switching tabs.
export const articleSourceHeadings = EditorState.transactionFilter.of(tr => {
	if (!tr.docChanged || (!tr.isUserEvent('input') && !tr.isUserEvent('delete'))) return tr;
	const doc = tr.newDoc;
	const ranges: { from: number; to: number }[] = [];
	tr.changes.iterChangedRanges((_oldFrom, _oldTo, from, to) => {
		const start = doc.lineAt(from).from;
		const end = doc.lineAt(to).to;
		// Avoid parsing the whole article on each letter typed in a heading.
		if (doc.lineAt(from).number === doc.lineAt(to).number && /\S[ \t]+\S/.test(doc.sliceString(start, from)) &&
			!doc.sliceString(start, from).trimStart().startsWith('>')) return;
		if (/(?:^|\n)[ \t>]*(?:#{1,6}(?:[ \t]|$)|=+[ \t]*(?:\n|$))/u.test(doc.sliceString(start, end))) {
			ranges.push({ from: start, to: end });
		}
	});
	if (!ranges.length) return tr;
	const text = doc.toString();
	const changes: ChangeSpec[] = [];
	// Use the Markdown parser to leave fenced and indented examples intact.
	const tree = commonmarkLanguage.parser.parse(text);
	let inMath = false;
	let previous = 0;
	const scanMath = (end: number) => {
		const markers = text.slice(previous, end).match(/^[ \t]*\$\$[ \t]*$/gm);
		if (markers && markers.length % 2) inMath = !inMath;
	};
	tree.iterate({
		enter(node) {
			if (node.type.name === 'FencedCode' || node.type.name === 'CodeBlock' || node.type.name === 'HTMLBlock') {
				scanMath(node.from);
				previous = node.to;
				return false;
			}
			if (!/^(?:ATXHeading[1456]|SetextHeading1)$/.test(node.name)) return;
			const marker = node.node.getChild('HeaderMark');
			if (!marker || !ranges.some(range => marker.from >= range.from && marker.to <= range.to)) return;
			scanMath(marker.from);
			previous = marker.to;
			if (inMath) return;
			const width = marker.to - marker.from;
			const setext = node.name === 'SetextHeading1';
			// Give typing another '#' a chance before a separating space.
			if (!setext && marker.to === doc.lineAt(marker.to).to && !tr.isUserEvent('input.paste')) return;
			changes.push({
				from: marker.from, to: marker.to,
				insert: setext ? '-'.repeat(width) : width === 1 ? '##' : '###',
			});
		},
	});
	return changes.length ? [tr, { changes, sequential: true }] : tr;
});
