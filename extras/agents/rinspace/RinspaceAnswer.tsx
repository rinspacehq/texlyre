// SPDX-License-Identifier: AGPL-3.0-or-later
import { markdownLanguage } from '@codemirror/lang-markdown';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { createElement, Fragment, memo, useMemo, useState, type ReactNode } from 'react';

type Node = ReturnType<typeof markdownLanguage.parser.parse>['topNode'];
const tags: Record<string, string> = {
	Paragraph: 'p', Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 's',
	BulletList: 'ul', OrderedList: 'ol', ListItem: 'li', Blockquote: 'blockquote',
	Table: 'table', TableRow: 'tr', TableHeader: 'tr', TableCell: 'td',
};
const punctuation = new Set(['HeaderMark', 'QuoteMark', 'ListMark', 'EmphasisMark', 'StrikethroughMark', 'TableDelimiter', 'CodeMark', 'CodeInfo']);
const literals = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'Link', 'Image', 'Autolink', 'HTMLBlock', 'HTMLTag']);

export function CopySource({ source, label }: { source: string; label: string }) {
	const [result, setResult] = useState('');
	return <button type="button" className="lin-copy" aria-label={label} onClick={async () => {
		try { await navigator.clipboard.writeText(source); setResult('已复制'); }
		catch { setResult('复制失败'); }
		setTimeout(() => setResult(''), 1500);
	}}>{result || label}</button>;
}

function Formula({ raw }: { raw: string }) {
	const displayMode = raw.startsWith('$$') || raw.startsWith('\\[');
	const offset = raw.startsWith('$') && !displayMode ? 1 : 2;
	const source = raw.slice(offset, -offset).trim();
	if (!source || source.length > 8192) return <code>{raw}</code>;
	let html: string;
	try {
		// Only KaTeX output is inserted as HTML. Raw Markdown never enters the DOM as markup.
		html = katex.renderToString(source, {
			displayMode, trust: false, strict: 'ignore', throwOnError: true,
			maxExpand: 300, maxSize: 20, output: 'htmlAndMathml',
		});
	} catch { return <code>{raw}</code>; }
	return <span className={displayMode ? 'lin-equation' : 'lin-formula'} title={source}>
		<span dangerouslySetInnerHTML={{ __html: html }} />
		{displayMode && <CopySource source={source} label="复制 LaTeX" />}
	</span>;
}

function renderAnswer(source: string): ReactNode {
	if (source.length > 120000) return source;
	const tree = markdownLanguage.parser.parse(source);
	const equations: { from: number; to: number; raw: string }[] = [];
	// Mask formulas before Markdown can interpret asterisks, pipes and subscripts.
	const math = /(?<!\\)(?:\$\$[\s\S]+?(?<!\\)\$\$|\\\[[\s\S]+?\\\]|\\\(.+?\\\)|\$(?![\s$])(?:\\.|[^$\n\\])+?(?<![\\\s])\$)/gu;
	const masked = source.replace(math, (raw: string, from: number) => {
		if (equations.length >= 200) return raw;
		for (let node: Node | null = tree.resolveInner(from, 1); node; node = node.parent)
			if (literals.has(node.name)) return raw;
		equations.push({ from, to: from + raw.length, raw });
		return 'x'.repeat(raw.length);
	});
	function text(from: number, to: number) {
		const result: ReactNode[] = [];
		for (const part of equations) {
			if (part.from >= to) break;
			if (part.from < from || part.to > to) continue;
			result.push(source.slice(from, part.from), <Formula key={part.from} raw={part.raw} />);
			from = part.to;
		}
		result.push(source.slice(from, to));
		return result;
	}
	function visit(node: Node): ReactNode {
		const { name, from, to } = node;
		if (punctuation.has(name)) return null;
		if (name === 'HorizontalRule') return <hr key={from} />;
		if (name === 'InlineCode') return <code key={from}>{source.slice(node.firstChild!.to, node.lastChild!.from)}</code>;
		if (name === 'FencedCode' || name === 'CodeBlock') {
			const code = name === 'CodeBlock' ? source.slice(from, to) :
				node.getChildren('CodeText').map(n => source.slice(n.from, n.to)).join('\n');
			return <pre key={from}><code>{code}</code><CopySource source={code} label="复制代码" /></pre>;
		}
		if (literals.has(name)) return source.slice(from, to);
		const children: ReactNode[] = [];
		let cursor = from;
		function gap(end: number) {
			if (end <= cursor) return;
			if (/^(Document|Table|TableHeader|TableRow|BulletList|OrderedList|ListItem)$/.test(name)
				&& !source.slice(cursor, end).trim()) return;
			children.push(...text(cursor, end));
		}
		for (let child = node.firstChild; child; child = child.nextSibling) {
			gap(child.from);
			children.push(visit(child));
			cursor = child.to;
		}
		gap(to);
		if (name === 'Table') return <table key={from}><tbody>{children}</tbody></table>;
		const tag = name.startsWith('ATXHeading') || name.startsWith('SetextHeading') ? 'strong' : tags[name];
		return createElement(tag ?? Fragment, { key: from }, ...children);
	}
	return visit((equations.length ? markdownLanguage.parser.parse(masked) : tree).topNode);
}

export const RinspaceAnswer = memo(function RinspaceAnswer({ source }: { source: string }) {
	const body = useMemo(() => renderAnswer(source), [source]);
	return <div className="lin-answer">{body}<CopySource source={source} label="复制原文" /></div>;
});
