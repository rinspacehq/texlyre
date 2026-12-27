// SPDX-License-Identifier: AGPL-3.0-or-later
import type { WorkIndex } from './RinspaceAgentIndex';

type Index = NonNullable<Awaited<ReturnType<WorkIndex['collect']>>>;
export type RenameMode = 'symbol' | 'term' | 'file';
type Edit = { startLine: number; endLine: number; startColumn: number; endColumn: number; replacement: string };
export type BatchItem = { path: string; fileId: string; expectedSha256: string; edits: Edit[]; newPath?: string };
export type RenameProposal = { items: BatchItem[]; problems: string[] };

function replaceReferences(text: string, mode: RenameMode, from: string, to: string, line: number) {
	const edits: Edit[] = [];
	const word = /[\p{L}\p{N}_]/u;
	const masked = text.replace(/`[^`]*`|\\(?:url|href)\{[^}]*\}|(?:https?|ftp):\/\/\S+|<!--.*?-->/gi, part => ' '.repeat(part.length));
	for (let at = masked.indexOf(from); at >= 0; at = masked.indexOf(from, at + from.length)) {
		const replacement = to;
		const left = masked.slice(0, at);
		const right = masked.slice(at + from.length);
		if (mode === 'symbol') {
			const latex = /\\(?:label|ref|eqref|autoref|cref|cite[pt]?)\{(?:[^{}]*,\s*)?$/i.test(left) && /^\s*[,}]/.test(right);
			const typst = left.endsWith('<') && right.startsWith('>') || left.endsWith('@') && !/^[\w.:-]/.test(right);
			const markdown = left.endsWith('{#') && right.startsWith('}') || left.endsWith('](#') && right.startsWith(')');
			const bib = /^\s*@\w+\s*\{\s*$/.test(left) && right.startsWith(',');
			if (!latex && !typst && !markdown && !bib) continue;
		} else if (mode === 'file') {
			const link = /(?:#include\s+"|\\(?:include|input)\s*\{|\]\()$/.test(left) && /^[")}]$/.test(right[0] ?? '');
			const catalog = /^\s*-\s+$/.test(left) && !right.trim();
			if (!link && !catalog) continue;
		} else if ((word.test(left.at(-1) ?? '') && word.test(from[0])) ||
			(word.test(right[0] ?? '') && word.test(from.at(-1)!)) || left.endsWith('\\')) continue;
		edits.push({ startLine: line, endLine: line, startColumn: at + 1, endColumn: at + from.length + 1, replacement });
	}
	return edits;
}

export function renameProposal(index: Index, mode: RenameMode, from: string, to: string): RenameProposal {
	const items: BatchItem[] = [], problems: string[] = [];
	if (!from.trim() || !to.trim() || from === to || /[\r\n\0]/.test(from + to) || Math.max(from.length, to.length) > 256)
		return { items, problems: ['名称无效'] };
	if (index.unreadable || index.skipped) problems.push('有文件未读完，无法确认全部引用。');
	if (mode === 'symbol' && !/^[\p{L}\p{N}_.:-]+$/u.test(to)) problems.push('标签名称包含不支持的字符。');
	const file = index.articles.get(from);
	if (mode === 'file') {
		if (!file || index.articles.has(to)) problems.push('目标文件已存在或找不到原文件。');
		if (from.split('/').slice(0, -1).join('/') !== to.split('/').slice(0, -1).join('/') ||
			from.split('.').at(-1) !== to.split('.').at(-1) || /["(){}\\#%]|(^|\/)\./.test(to))
			problems.push('请在原目录内改名并保留扩展名。');
		if (index.order.get(from) === 0) problems.push('入口文件需要同步修改工程配置。');
	}
	let definitions = 0, collision = false;
	for (const article of index.articles.values()) {
		const { path, fileId, contentSha256, rows } = article;
		const edits: Edit[] = [];
		for (const row of rows) {
			if (row.kind === 'label' || row.kind === 'bibliography') {
				if (row.symbols.includes(from)) definitions++;
				if (row.symbols.includes(to)) collision = true;
			}
			if (mode === 'file' && /^\s*-\s+/.test(row.text) && !article.catalog) continue;
			if (mode === 'file' && path === from && row.text.includes(from))
				problems.push('文件含自身引用，需单独检查。');
			edits.push(...replaceReferences(row.text, mode, from, to, row.line));
			if (mode === 'file' && from.length > 4 && from.endsWith('.tex') && row.text.includes('\\')) {
				edits.push(...replaceReferences(row.text, mode, from.slice(0, -4), to.slice(0, -4), row.line));
			}
		}
		if (!edits.length) continue;
		if (edits.length > 64) problems.push(path + ' 超过单文件修改上限。');
		items.push({ path, fileId, expectedSha256: contentSha256, edits });
	}
	if (mode === 'symbol' && (definitions !== 1 || collision)) problems.push(collision ? '新标签已存在。' : '标签定义缺失或不唯一。');
	if (mode === 'file' && file)
		items.push({ path: from, newPath: to, fileId: file.fileId, expectedSha256: file.contentSha256, edits: [] });
	if (!items.length) problems.push('没有找到可安全替换的内容。');
	return { items, problems: [...new Set(problems)] };
}

export async function applyBatch(items: BatchItem[], apply: (item: BatchItem) => Promise<boolean>) {
	const completed: BatchItem[] = [];
	for (const item of items) {
		try { if (!await apply(item)) break; }
		catch { break; }
		completed.push(item);
	}
	return { completed, remaining: items.slice(completed.length) };
}

type SymbolChange = { from: string; to: string };
export type LinkedEdit = { item: BatchItem; excerpt: string; definition: string };
function cleanSymbolLine(text: string, path: string) {
	if (/\.tex$/i.test(path)) return text.replace(/(?<!\\)%.*/, '');
	if (/\.typ$/i.test(path)) return text.replace(/\/\/.*/, '');
	return text.replace(/`[^`]*`|<!--.*?-->/g, s => ' '.repeat(s.length));
}

function declarations(path: string, text: string) {
	const re = /\.typ$/i.test(path) ? /<([\p{L}\p{N}_.:-]+)>/gu :
		/\.md$/i.test(path) ? /\{#([\p{L}\p{N}_.:-]+)\}/gu :
			/\.tex$/i.test(path) ? /\\label\{([\p{L}\p{N}_.:-]+)\}/gu : /$^/g;
	return Array.from(cleanSymbolLine(text, path).matchAll(re), match => match[1]).filter(Boolean);
}

export function changedSymbol(path: string, before: string, after: string): SymbolChange | undefined {
	const a = declarations(path, before), b = declarations(path, after);
	if (a.length !== 1 || b.length !== 1 || a[0] === b[0] || Math.max(a[0].length, b[0].length) > 160) return;
	return { from: a[0], to: b[0] };
}

export function linkedEdits(snapshot: Index, definition: string, change: SymbolChange): LinkedEdit[] {
	if (snapshot.skipped || snapshot.unreadable) return [];
	const hits: LinkedEdit[] = [];
	let count = 0;
	const ext = definition.split('.').at(-1);
	for (const article of snapshot.articles.values()) {
		const { path, rows, fileId, contentSha256 } = article;
		if (path.split('.').at(-1) !== ext) continue;
		for (const row of rows) {
			for (const label of declarations(path, row.text)) {
				if (label === change.from || (label === change.to && (path !== definition || ++count > 1))) return [];
			}
			if (!row.text.includes(change.from) || hits.length >= 12) continue;
			const text = cleanSymbolLine(row.text, path);
			for (const edit of replaceReferences(text, 'symbol', change.from, change.to, row.line)) {
				const left = text.slice(0, edit.startColumn - 1);
				const related = ext === 'tex' ? /\\(?:ref|eqref|autoref|[cC]ref)\{(?:[^{}]*,\s*)?$/.test(left) :
					ext === 'typ' ? /(?:^|[^\p{L}\p{N}_\\])@$/u.test(left) : ext === 'md' && left.endsWith('](#');
				if (!related || hits.length >= 12) continue;
				hits.push({ definition, excerpt: text.slice(Math.max(0, edit.startColumn - 40), edit.endColumn + 60),
					item: { path, fileId, expectedSha256: contentSha256, edits: [edit] } });
			}
		}
	}
	return count === 1 ? hits : [];
}
