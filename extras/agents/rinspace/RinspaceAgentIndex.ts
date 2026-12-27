// SPDX-License-Identifier: AGPL-3.0-or-later
import { orderedSources } from './RinspaceAgentFiles';

export type IndexRecord = {
	fileId: string; path: string; contentSha256: string; content: string; bytes: number;
};
type Source = Omit<IndexRecord, 'content'>;
type Row = { line: number; text: string; kind: string; symbols: string[] };
type Article = Source & { rows: Row[]; revision: string; links: string[]; catalog: boolean };
export type IndexCandidate = { path: string; file: { id: string; lastModified?: number; size?: number; documentId?: string } };
export type IndexOptions = {
	entry?: string; book?: boolean; active?: string; revision: string;
	fresh: (id: string) => boolean; read: (path: string) => Promise<IndexRecord | undefined>;
	cancelled: () => boolean;
};

const aliases = [
	['蕴含', '推出', 'implies', '\\implies', '\\Rightarrow', '⇒'],
	['当且仅当', '充要条件', '等价于', 'iff', '\\iff', '\\Leftrightarrow', '⇔'],
	['空集', 'emptyset', '\\varnothing', '∅'],
	['引理', 'lemma', '辅助定理'], ['推论', 'corollary'], ['证明', '论证', 'proof'],
	['导数', '微商', 'derivative'], ['连续性', 'continuity'],
	['上确界', '最小上界', 'supremum', '\\sup'], ['下确界', '最大下界', 'infimum', '\\inf'],
	['单射', '一一映射', 'injective'], ['满射', '映上', 'surjective'],
	['无穷大', '无限大', '\\infty', '∞'], ['任意', '对于所有', '\\forall', '∀'],
	['正交', 'orthogonal', '\\perp', '⊥'], ['偏导数', '偏微商', 'partial derivative'],
	['偏导符号', '\\partial', '∂'], ['存在', '\\exists', '∃'], ['属于', '\\in', '∈'],
	['不属于', '\\notin', '∉'], ['并集', '\\cup', '∪'], ['交集', '\\cap', '∩'],
	['小于等于', '不大于', '\\le', '\\leq', '≤'], ['大于等于', '不小于', '\\ge', '\\geq', '≥'],
	['级数', 'series'], ['收敛', 'converges', 'convergence'], ['单调性', 'monotonicity'],
	['柯西列', '基本列', 'cauchy sequence'], ['零空间', '核空间', 'null space'],
	['参考文献', 'bibliography', '文献表'], ['图表', '插图', 'figure'],
];
const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
function near(query: string): string[] {
	const key = normalize(query);
	const words = aliases.find(group => group.some(term => normalize(term) === key)) ?? [];
	return words.map(normalize).filter(word => word !== key);
}

// In related mode do not mistake "different" for iff, or \infty
// for \in. A rejected substring may precede a valid hit on the same line.
function occurrence(line: string, key: string, whole: boolean, alias = false) {
	if (!key) return -1;
	const word = whole ? /[\p{L}\p{N}_]/u : /[a-z0-9_]/i;
	const left = whole || (alias && /^[a-z]/i.test(key));
	const right = whole || (alias && /[a-z]$/i.test(key));
	for (let i = line.indexOf(key); i >= 0; i = line.indexOf(key, i + 1)) {
		if (left && word.test(line[i - 1] ?? '')) continue;
		if (right && word.test(line[i + key.length] ?? '')) continue;
		return i;
	}
	return -1;
}

function rows(content: string, path: string) {
	const result: Row[] = [];
	let fence = '';
	let verbatim = false;
	for (const [i, original] of content.split('\n').entries()) {
		let text = original;
		if (/\.(?:md|typ)$/i.test(path)) {
			const delimiter = text.match(/^\s*(`{3,}|~{3,})/)?.[1];
			if (delimiter) {
				if (!fence) fence = delimiter;
				else if (delimiter.startsWith(fence)) fence = '';
				continue;
			}
			if (fence) continue;
		}
		if (/\.(?:tex|sty|cls)$/i.test(path)) {
			if (/\\begin\{(?:verbatim|lstlisting|minted)\}/.test(text)) verbatim = true;
			if (verbatim) {
				if (/\\end\{(?:verbatim|lstlisting|minted)\}/.test(text)) verbatim = false;
				continue;
			}
			text = text.replace(/(?<!\\)%.*/, '');
		}
		if (!text.trim()) continue;
		const symbols = new Set<string>();
		let kind = 'text';
		if (/^\s*(?:#{1,6}\s|=+\s|\\(?:part|chapter|(?:sub)*section)\*?\{)/.test(text)) kind = 'heading';
		if (/^(?:\s*\\begin\{(?:theorem|definition|lemma)|.*(?:定理|定义|引理|命题))/.test(text)) kind = 'definition';
		if (/\\(?:begin\{(?:figure|table)|includegraphics)|#(?:figure|image|table)\(|!\[/.test(text)) kind = 'figure';
		if (/\$\$|\\begin\{(?:equation|align)|\\\[/.test(text)) kind = 'equation';
		for (const hit of text.matchAll(/\\(label|ref|eqref|autoref|cref|cite[pt]?)\{([^{}]+)\}/gi)) {
			kind = hit[1] === 'label' ? 'label' : hit[1].startsWith('cite') ? 'citation' : 'reference';
			hit[2].split(',').forEach(s => symbols.add(s.trim()));
		}
		for (const hit of text.matchAll(/\\(?:newcommand|renewcommand|providecommand|def)\*?\s*\{?(\\[a-zA-Z]+)|#let\s+([\w-]+)/g)) {
			kind = 'macro';
			symbols.add(hit[1] || hit[2]);
		}
		if (path.endsWith('.bib')) {
			const bib = text.match(/^\s*@\w+\s*\{\s*([^,]+),/);
			if (bib) { kind = 'bibliography'; symbols.add(bib[1]); }
		} else if (/\.(?:typ|md)$/.test(path)) {
			for (const hit of text.matchAll(/(?:<([\w.:-]+)>|@([\w.:-]+)|\{#([\w.:-]+)\})/g)) {
				kind = hit[2] ? 'reference' : 'label';
				symbols.add(hit[1] || hit[2] || hit[3]);
			}
		}
		result.push({ line: i + 1, text, kind, symbols: [...symbols] });
	}
	return result;
}

// Kept in the owning project panel only. Never write an index to the repository,
// the remote model or another project. Re-read live documents on every lookup.
export class WorkIndex {
	private entries = new Map<string, Article>();
	private generation = 0;
	private revision = '';
	constructor(readonly projectId: string) {}

	clear() { this.generation++; this.entries.clear(); }

	async collect(files: IndexCandidate[], options: IndexOptions) {
		const { entry, book, cancelled, read } = options;
		if (this.revision !== options.revision) {
			this.revision = options.revision;
			this.generation++;
			const present = new Set(files.map(row => row.path));
			for (const [key, cached] of this.entries)
				if (!present.has(key) || cached.catalog || cached.links.length) this.entries.delete(key);
		}
		const start = this.generation;
		const visible = new Set(files.map(f => f.path));
		const ordered = files.slice().sort((a, b) => Number(b.path === entry) - Number(a.path === entry) ||
			Number(b.file.id === options.active) - Number(a.file.id === options.active) || a.path.localeCompare(b.path));
		const articles = new Map<string, Article>();
		let skipped = 0, unreadable = 0, size = 0, lines = 0;
		for (const { file, path } of ordered) {
			if (cancelled() || this.generation !== start) return;
			if (size >= 8 * 1024 * 1024 || lines >= 80000) { skipped++; continue; }
			const revision = JSON.stringify([file.id, file.lastModified, file.size]);
			let item = this.entries.get(path);
			const catalog = Boolean(book && path === entry);
			const dynamic = Boolean(file.documentId || file.id === options.active || options.fresh(file.id) || !file.lastModified);
			if (!item || item.revision !== revision || item.catalog !== catalog || dynamic) {
				const record = await read(path);
				if (cancelled() || this.generation !== start) return;
				if (!record || record.fileId !== file.id) { this.entries.delete(path); unreadable++; continue; }
				if (!item || record.contentSha256 !== item.contentSha256 || item.revision !== revision || item.catalog !== catalog) {
					const { content, ...source } = record;
					item = { fileId: source.fileId, contentSha256: source.contentSha256, bytes: source.bytes, path,
						revision, rows: rows(content, path), catalog, links: (catalog || /\.(?:tex|typ)$/.test(path))
							? orderedSources(path, content, visible).map(s => s.path) : [] };
					if (!dynamic) this.entries.set(path, item);
				}
			}
			if (dynamic) this.entries.delete(path);
			size += item.bytes;
			lines += item.rows.length;
			articles.set(path, item);
		}
		const order = new Map<string, number>(), visiting = new Set<string>(), cycles = new Set<string>();
		const walk = (path: string) => {
			if (visiting.has(path)) { cycles.add(path); return; }
			if (order.has(path) || !articles.has(path)) return;
			visiting.add(path);
			order.set(path, order.size);
			for (const child of articles.get(path)!.links) walk(child);
			visiting.delete(path);
		};
		if (entry) walk(entry);
		return { articles, order, cycles: [...cycles], skipped, unreadable };
	}
}

export function rankedEvidence(index: NonNullable<Awaited<ReturnType<WorkIndex['collect']>>>,
	query: string, related: boolean, limit: number, offset: number, strict = false, whole = false) {
	const key = strict ? query : normalize(query);
	const synonyms = related && !strict && !whole ? near(query) : [];
	const hits: { path: string; fileId: string; contentSha256: string; score: number; rank: number;
		match: { line: number; column: number; text: string; kind: string; reason: string } }[] = [];
	for (const { path, fileId, contentSha256, rows } of index.articles.values()) {
		for (const row of rows) {
			const line = strict ? row.text : normalize(row.text);
			const symbol = row.symbols.some(s => (strict ? s : normalize(s)) === key);
			let at = occurrence(line, key, whole && !symbol);
			const alternative = at < 0;
			if (alternative) {
				for (const word of synonyms) {
					at = occurrence(line, word, false, true);
					if (at >= 0) break;
				}
				if (at < 0) continue;
			}
			const score = (symbol ? 100 : alternative ? 10 : 50) + (row.kind === 'text' ? 0 : 5);
			hits.push({ path, fileId, contentSha256, score, rank: index.order.get(path) ?? 100000,
				match: { line: row.line, column: at + 1, text: row.text.slice(Math.max(0, at - 140), at + 260),
					kind: row.kind, reason: symbol ? 'symbol' : alternative ? 'alias' : 'literal' } });
		}
	}
	hits.sort((a, b) => b.score - a.score || a.rank - b.rank || a.path.localeCompare(b.path) || a.match.line - b.match.line);
	return {
		results: hits.slice(offset, offset + limit).map(({ path, fileId, contentSha256, match }) =>
			({ path, fileId, contentSha256, matches: [match] })),
		more: hits.length > offset + limit,
		exclusions: { overBudget: index.skipped, unreadable: index.unreadable },
		cycles: index.cycles.slice(0, 8),
	};
}

// Use the same exclusion of fenced examples, comments and verbatim blocks
// as navigation. Match complete headings, never an incidental mention.
export function hasHeading(path: string, content: string, title: string) {
	return rows(content, path).some(({ text }) => {
		const heading = text.trim().match(/^(?:#{1,6}|=+)\s+(.+?)\s*(?:#+|<[\w.:-]+>)?$/)?.[1] ??
			text.trim().match(/^\\(?:part|chapter|(?:sub)*section)\*?\{([^{}]+)\}/)?.[1];
		return heading?.trim().normalize() === title.normalize();
	});
}
