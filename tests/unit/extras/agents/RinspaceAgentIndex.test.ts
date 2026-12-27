// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, webcrypto } from 'node:crypto';
import { rankedEvidence, WorkIndex, type IndexCandidate } from '@extras/agents/rinspace/RinspaceAgentIndex';

jest.mock('@src/utils/fileUtils', () => ({ isTemporaryFile: () => false, isBinaryFile: () => false }));

function fixture(contents: Record<string, string>, root: string) {
	const index = new WorkIndex('a');
	const files: IndexCandidate[] = Object.keys(contents).map(path => ({ path, file: { id: path, lastModified: 1 } }));
	const read = jest.fn(async (path: string) => ({ fileId: path, path, content: contents[path],
		contentSha256: createHash('sha256').update(contents[path]).digest('hex'), bytes: contents[path].length }));
	let cancelled = false;
	const collect = () => index.collect(files, { book: true, entry: root, revision: JSON.stringify(files),
		fresh: () => false, read, cancelled: () => cancelled });
	return { index, files, read, collect, stop: () => { cancelled = true; } };
}

test('rank in chapter order, update only edited chapters, reflect moves, renames and unsaved Y.Text', async () => {
	const source = { 'index.md': '- z.md\n- a.md', 'a.md': '## 证明\n正文', 'z.md': '## 证明\n旧版' };
	const { files, read, collect, index, stop } = fixture(source, 'index.md');
	const search = async (word: string) => rankedEvidence((await collect())!, word, true, 5, 0).results;
	expect((await search('论证')).map(m => m.path)).toEqual(['z.md', 'a.md']);
	read.mockClear();
	expect(await search('旧版')).toHaveLength(1);
	expect(read).not.toHaveBeenCalled();
	source['index.md'] = '- a.md\n- z.md';
	files[0].file.lastModified = 2;
	expect((await search('证明')).map(m => m.path)).toEqual(['a.md', 'z.md']);
	expect(read.mock.calls).toEqual([['index.md']]);
	files[2].file.documentId = 'linked';
	await search('旧版');
	source['z.md'] = '## 证明\n协作';
	expect(await search('旧版')).toHaveLength(0);
	expect((await search('协作'))[0].matches[0].line).toBe(2);
	index.clear();
	read.mockClear();
	await search('证明');
	expect(read).toHaveBeenCalledTimes(3);
	stop();
	expect(await collect()).toBeUndefined();
});

test('cycles, labels, references, citations, macros and local aliases do not require an external service', async () => {
	const { collect } = fixture({
		'root.tex': '\\input{chapter}\n\\newcommand{\\abc}{test}\n\\cite{author}\n\\ref{eq:x}',
		'chapter.tex': '\\input{root}\n\\label{eq:x}\n最小上界\n\\Rightarrow\n% hidden\n\\begin{verbatim}\n\\label{no}\n\\end{verbatim}',
		'library.bib': '@article{author,\ntitle={work}}',
		'book.typ': '#let myVar = 2\n#figure(image("a.png")) <fig:a>\n@fig:a',
	}, 'root.tex');
	const snapshot = (await collect())!;
	expect(snapshot.cycles).toEqual(['root.tex']);
	const find = (query: string, related = true) => rankedEvidence(snapshot, query, related, 5, 0).results;
	expect(find('eq:x').map(m => m.matches[0].kind)).toEqual(['reference', 'label']);
	expect(find('author').map(m => m.matches[0].kind)).toEqual(['citation', 'bibliography']);
	expect(find('\\abc')[0].matches[0].kind).toBe('macro');
	expect(find('fig:a').map(m => m.matches[0].kind)).toEqual(['label', 'reference']);
	for (const query of ['上确界', '⇒']) {
		expect(find(query, false)).toHaveLength(0);
		expect(find(query)[0]).toMatchObject({ path: 'chapter.tex', matches: [{ reason: 'alias' }] });
	}
	expect(find('no')).toHaveLength(0);
	expect(find('hidden')).toHaveLength(0);
});

test('three-chapter refactor plans from exact references, leaves code and links alone and reports partial writes', async () => {
	const { renameProposal, applyBatch } = await import('@extras/agents/rinspace/RinspaceAgentRefactor');
	const { collect } = fixture({
		'index.md': '- a.md\n- b.md\n- c.md',
		'a.md': '# A\n## 定理 {#lemma-a}',
		'b.md': '# B\n[定理](#lemma-a)\n[相似](#lemma-ab)\n[外部](https://example.org/#lemma-a)',
		'c.md': '# C\n见 @lemma-a\n~~~md\n@lemma-a\n~~~\n`@lemma-a`',
	}, 'index.md');
	const index = (await collect())!;
	const proposal = renameProposal(index, 'symbol', 'lemma-a', 'lemma-z');
	expect(proposal.problems).toEqual([]);
	expect(proposal.items.map(item => [item.path, item.edits.map(e => e.startLine)])).toEqual([
		['a.md', [2]], ['b.md', [2]], ['c.md', [2]],
	]);
	const changes = await applyBatch(proposal.items, async item => item.path !== 'c.md');
	expect(changes.completed.map(item => item.path)).toEqual(['a.md', 'b.md']);
	expect(changes.remaining.map(item => item.path)).toEqual(['c.md']);
	expect(renameProposal(index, 'file', 'c.md', 'tail.md').items.map(item => item.path)).toEqual(['index.md', 'c.md']);
	expect(renameProposal(index, 'file', 'index.md', 'main.md').problems.length).toBeGreaterThan(0);
});

test('a label edit suggests only local references and rejects duplicate or still-defined labels', async () => {
	const { linkedEdits, changedSymbol } = await import('@extras/agents/rinspace/RinspaceAgentRefactor');
	const changed = changedSymbol('b.tex', '\\label{eq:x}', '\\label{eq:y}')!;
	expect(changed).toEqual({ from: 'eq:x', to: 'eq:y' });
	const content = {
		'a.tex': '\\input{b}\n\\ref{eq:x} \\ref{eq:xx} \\cite{eq:x}\n% \\ref{eq:x}\n\\begin{verbatim}\n\\ref{eq:x}\n\\end{verbatim}',
		'b.tex': '\\label{eq:y}\n\\eqref{eq:x}',
		'c.md': 'see @eq:x',
	};
	const collect = async (extra: string) => (await fixture({ ...content, 'other.tex': extra }, 'a.tex').collect())!;
	const hits = linkedEdits(await collect(''), 'b.tex', changed);
	expect(hits.map(h => h.item.path)).toEqual(['a.tex', 'b.tex']);
	expect(hits[0].item.edits).toEqual([{ startLine: 2, startColumn: 6, endLine: 2, endColumn: 10, replacement: 'eq:y' }]);
	expect(linkedEdits(await collect('\\label{eq:y}'), 'b.tex', changed)).toEqual([]);
	expect(linkedEdits(await collect('\\label{eq:x}'), 'b.tex', changed)).toEqual([]);
	expect(changedSymbol('a.tex', 'x % \\label{old}', 'x % \\label{new}')).toBeUndefined();
});


import { auditWorkspace, changedLines, measure, scopeLines } from '@extras/agents/rinspace/RinspaceAgentAudit';
beforeAll(() => {
	Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
});
const chapter = { kind: 'chapter' as const, ref: { path: 'a.tex' } };
const refs = { kind: 'references' as const, description: '所有引用唯一' };
async function inspect(content: string) {
	const { collect } = fixture({ 'a.tex': content, 'library.bib': '@article{real, title={A}}' }, 'a.tex');
	return auditWorkspace((await collect())!, chapter, scopeLines(chapter, content));
}

test('local review reports line and evidence, survives edits without calling math verified', async () => {
	const content = '显然 $x^2=1 \\implies x=1$\n见 \\cite{fake}。\n% \\ref{foo}\n\\begin{verbatim}\n\\ref{foo}\n\\end{verbatim}';
	const before = await inspect(content);
	expect(before.findings.map(f => [f.area, f.line, f.verified])).toEqual([['推理', 1, false], ['反例', 1, true], ['引用', 2, false]]);
	expect(before.findings[2].evidence).toContain('fake');
	expect(measure(refs, before).status).toBe('失败');
	const after = await inspect(content.replace('fake', 'real'));
	expect(after.version).not.toBe(before.version);
	expect(measure(refs, after, before).status).toBe('通过');
	const removed = await inspect('只剩结论');
	expect(measure(refs, removed, before).status).toBe('未验证');
	expect(measure({ ...refs, kind: 'manual' }, after).status).toBe('未验证');
	expect(measure({ ...refs, kind: 'render' }, after).status).toBe('未验证');
	expect(measure({ ...refs, kind: 'render' }, after, before, { status: 'error', mainFile: 'a.tex', version: 'abc' }))
		.toEqual({ status: '失败', version: 'abc', note: expect.any(String) });
});
test('audit scope is anchored to exact UTF-16 positions and excludes unchanged lines', () => {
	const text = '一\n🌱定理\n正文';
	const selection = { kind: 'selection' as const, ref: { path:'a.md', text: '定理\n正', location: '2:3–3:2' } };
	expect([...scopeLines(selection, text).get('a.md')!]).toEqual([2,3]);
	expect(() => scopeLines(selection, text.replace('定', '公'))).toThrow('变化');
	expect([...changedLines('a\nb\nc\nd', 'a\nB\nc\nD')]).toEqual([2, 4]);
	expect([...changedLines('a\nb\nc\nd', 'a\nf\ng\nb\nc\nD')]).toEqual([2, 3, 6]);
});
test('reports conflicting labels and suppresses sensitive evidence, does not run snippets', async () => {
	const secret = 'fixture-password-123';
	const check = await inspect('\\label{a}\n\\label{a}\n密码：' + secret + '\n\\ref{a}');
	expect(check.findings.map(f => f.area)).toEqual(['符号','符号','隐私','引用']);
	expect(JSON.stringify(check.findings)).not.toContain(secret);
	expect(measure(refs, check).status).toBe('失败');
});


test('related top five hits against literal lookup on an offline 1200-file corpus', async () => {
	const known = [
		['最小上界', '上确界'], ['基本列', '柯西列'], ['微商', '导数'], ['核空间', '零空间'],
		['≤', '\\leq'], ['∈', '\\in'], ['⇒', '\\Rightarrow'], ['∃', '\\exists'],
		['eq:exact', '\\label{eq:exact}'], ['lem:two', '\\ref{lem:two}'],
		['\\ExactMacro', '\\newcommand{\\ExactMacro}{}'], ['cite:t', '\\cite{cite:t}'],
	];
	const contents: Record<string, string> = {};
	for (let i = 0; i < 1200; i++) {
		contents['part-' + i + '.tex'] = 'Differentials $x \\infty$, \\left( \\infty \\right). ' + i;
	}
	known.forEach(([, actual], i) => { contents['part-' + (1100+i) + '.tex'] = actual; });
	const index = (await fixture(contents, 'part-0.tex').collect())!;
	expect(index.articles.size).toBe(1200);
	const hits = (related: boolean) => known.map(([term], i) =>
		rankedEvidence(index, term, related, 5, 0).results.some(row => row.path === 'part-' + (1100+i) + '.tex'));
	expect(hits(false)).toEqual([...Array(8).fill(false), ...Array(4).fill(true)]);
	expect(hits(true)).toEqual(Array(12).fill(true));
	expect(rankedEvidence(index, '当且仅当', true, 5, 0).results).toEqual([]);
});

test('whole token lookup continues past a nonmatching prefix', async () => {
	const snapshot = (await fixture({ 'a.tex': 'concatenate cat' }, 'a.tex').collect())!;
	const hit = rankedEvidence(snapshot, 'cat', false, 5, 0, true, true).results;
	expect(hit[0].matches[0].column).toBe(13);
});

test('review flags contradictory signs within one branch, without grading or changing a proof', async () => {
	const audit = await inspect([
		'If $x < 0$, then multiplying both sides by the nonnegative number $x$ gives the result.',
		'若 $a > 0$，在两边同乘非正数 $a$。',
		'If $q \\lt 0$, multiply by the non-negative real $q$.',
		'若 $t<0$，令 $y=-t$，同乘非负数 $y$。',
		'If $u<0$, use the nonnegative number $-u$.',
		'If $a<0$, use $-a$. If $a>0$, use the nonnegative number $a$.',
		'若 $A<0$，同乘非负数 $a$。',
		'\\begin{verbatim}', '若 $a>0$，非正数 $a$。', '\\end{verbatim}',
	].join('\n'));
	expect(audit.findings.map(f => [f.area, f.line, f.verified])).toEqual([
		['推理',1,false], ['推理',2,false], ['推理',3,false],
	]);
	expect(audit.findings[1].evidence).toContain('a > 0');
});
