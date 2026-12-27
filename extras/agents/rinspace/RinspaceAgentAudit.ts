// SPDX-License-Identifier: AGPL-3.0-or-later
import { diff } from '@codemirror/merge';
import type { WorkIndex } from './RinspaceAgentIndex';
import type { Reference } from './RinspaceAgentPrompt';
import { sha256 } from './RinspaceAgentCommitScope';

type Workspace = NonNullable<Awaited<ReturnType<WorkIndex['collect']>>>;
type Lines = Map<string, Set<number> | 'all'>;
export type AuditTarget = { kind: 'selection' | 'chapter' | 'changes'; ref?: Reference };
export type Finding = {
	path: string; id: string; digest: string; line: number;
	area: '推理' | '引用' | '符号' | '隐私' | '反例';
	evidence: string; verified: boolean; key?: string;
};
export type Audit = {
	version: string; paths: string[]; findings: Finding[]; incomplete: boolean;
	resolved: number; checked: number; covered: Record<string, number>; target: AuditTarget; omissions: number;
};

export function changedLines(left: string, right: string) {
	const touched = new Set<number>();
	const deltas = diff(left, right, { scanLimit: 800 });
	let offset = 0, line = 1;
	for (const { fromB, toB } of deltas) {
		while (offset < fromB) if (right[offset++] === '\n') line++;
		touched.add(line);
		while (offset < toB) {
			if (right[offset++] !== '\n') continue;
			line++;
			if (offset < toB) touched.add(line);
		}
	}
	return touched;
}

export function scopeLines(target: AuditTarget, content: string): Lines {
	const ref = target.ref;
	if (!ref) throw new Error('请打开需要审阅的文件。');
	if (target.kind === 'chapter') return new Map([[ref.path, 'all']]);
	const numbers = ref.location?.match(/^(\d+):(\d+)[–-](\d+):(\d+)$/);
	if (ref.text && numbers) {
		const [, start, col, end, last] = numbers.map(Number);
		const lines = content.split('\n');
		const rows = lines.slice(start - 1, end);
		if (rows.length && start > 0 && end <= lines.length && col > 0 && last > 0) {
			rows[rows.length - 1] = rows[rows.length - 1].slice(0, last - 1);
			rows[0] = rows[0].slice(col - 1);
			if (rows.join('\n') === ref.text)
				return new Map([[ref.path, new Set(rows.flatMap((s, i) => s.trim() ? [start + i] : []))]]);
		}
	}
	throw new Error('原选区已变化，请重新选择。');
}

function source(path: string, text: string) {
	const mask = (s: string) => ' '.repeat(s.length);
	if (path.endsWith('.typ')) text = text.replace(/\/\/.*/, '');
	return text.replace(/`[^`]*`|<!--.*?-->/g, mask);
}
// A review hint, never a proof checker or a write gate. Compare only
// simple, explicit sign assumptions and the same symbol in that case.
function conflictingSign(text: string) {
	for (const clause of text.split(/(?=\bif\b|若|当)|[;；。!?！？」]/i)) {
		const condition = clause.match(/^(?:if\b|若|当)\s*\$\s*([a-zA-Z])\s*(<|>|\\lt|\\gt)\s*0\s*\$/i);
		if (!condition) continue;
		const [, variable, relation] = condition;
		const negative = relation === '<' || relation === '\\lt';
		const label = negative ? '非负' : '非正';
		const rest = clause.slice(condition[0].length).split(/\.\s/)[0];
		const descriptions = rest.matchAll(/(\bnon-?(?:negative|positive)\b\s*(?:real\s*)?(?:number\s*)?|非[正负](?:实?数)?)\s*\$\s*([a-zA-Z])\s*\$/gi);
		for (const [, sign, symbol] of descriptions) {
			if (symbol !== variable || /负|negative/i.test(sign) !== negative) continue;
			return '本分支假设 ' + variable + (negative ? ' < 0' : ' > 0') +
				'，后文却把同一变量称作' + label + '数。请核对乘数的符号和不等号方向。';
		}
	}
}

function symbols(path: string, text: string) {
	const definitions: string[] = [], refs: string[] = [];
	if (/\.bib$/i.test(path)) {
		const match = text.match(/^\s*@\w+\s*\{\s*([^,]+),/);
		if (match) definitions.push('bib:' + match[1].trim());
	} else if (/\.(tex|sty|cls)$/i.test(path)) {
		for (const [, op, arg] of text.matchAll(/\\(label|bibitem|ref|eqref|autoref|[cC]ref|cite[pt]?)\{([^{}]{1,512})\}/g)) {
			const list = ['label', 'bibitem'].includes(op) ? definitions : refs;
			const prefix = /^(bibitem|cite)/.test(op) ? 'bib:' : 'id:';
			list.push(...arg.split(',').filter(k => k.trim()).map(k => prefix + k.trim()));
		}
	} else if (/\.(typ|md)$/i.test(path)) {
		const typst = /\.typ$/i.test(path);
		for (const [, label] of text.matchAll(typst ? /<([\p{L}\p{N}_.:-]+)>/gu : /\{#([\p{L}\p{N}_.:-]+)\}/gu))
			definitions.push('id:' + label);
		for (const [, key] of text.matchAll(/\]\(#([^)]+)\)/g)) refs.push('id:' + key);
		for (const [, key] of text.matchAll(/(?<![\p{L}\p{N}_\\])@([\p{L}\p{N}_:-]+(?:\.[\p{L}\p{N}_:-]+)*)/gu))
			refs.push((typst ? 'any:' : 'bib:') + key);
	}
	return { definitions, refs };
}

export async function auditWorkspace(snapshot: Workspace, target: AuditTarget, lines: Lines, skipped = 0): Promise<Audit> {
	const definitions = new Map<string, number>();
	const findings: Finding[] = [];
	const covered: Record<string, number> = Object.create(null);
	let resolved = 0, checked = 0, omissions = 0;
	const files = [...snapshot.articles.values()];
	const version = await sha256(JSON.stringify(files.map(f => [f.path, f.fileId, f.contentSha256]).sort((a,b) => a[0].localeCompare(b[0]))));
	for (const f of files) for (const row of f.rows) {
		for (const key of symbols(f.path, source(f.path, row.text)).definitions)
			definitions.set(key, 1 + (definitions.get(key) ?? 0));
	}
	for (const [path, range] of lines) {
		const file = snapshot.articles.get(path);
		if (!file) { skipped++; continue; }
		for (const { line, text: raw } of file.rows) {
			if (range !== 'all' && !range.has(line)) continue;
			const text = source(path, raw);
			const add = (area: Finding['area'], evidence: string, verified: boolean, key?: string) => {
				if (findings.length >= 64) { omissions++; return; }
				findings.push({ path, id: file.fileId, digest: file.contentSha256, line, area, evidence, verified, key });
			};
			if (/(?:BEGIN (?:[A-Z]+ )?PRIVATE KEY|(?:token|password|api[_-]?key|密码)\s*[:=：]\s*\S{6})/i.test(raw)) {
				add('隐私', '疑似含凭据。仅在本地检查，应先移除。', false);
				continue;
			}
			const { refs, definitions: local } = symbols(path, text);
			for (const key of local) if ((definitions.get(key) ?? 0) > 1)
				add('符号', '索引中有多处定义 ' + key.slice(key.indexOf(':') + 1), true, key);
			for (const key of refs) {
				checked++;
				covered[path] = (covered[path] ?? 0) + 1;
				const name = key.slice(key.indexOf(':') + 1);
				const count = key.startsWith('any:') ? (definitions.get('id:' + name) ?? 0) + (definitions.get('bib:' + name) ?? 0)
					: definitions.get(key) ?? 0;
				if (count === 1) resolved++;
				else add('引用', (count ? '存在多处定义 ' : '本地索引未找到定义 ') + name.slice(0, 128), false, key);
			}
			const sign = conflictingSign(text);
			if (sign) add('推理', sign, false);
			const compact = text.replace(/[\s$]/g, '');
			if (/(?:显然|易知|易证|不难|略去证明|证明从略|trivial(?:ly)?|obviously|clearly)/i.test(text))
				add('推理', '结论依赖省略的步骤，请核实所用条件或补充论证。', false);
			if (/x\^(?:2|\{2\})=1(?:[,，]?则|所以|⇒|=>|\\(?:implies|Rightarrow))x=1(?![.\d])/.test(compact)) {
				const x = -1;
				if (x ** 2 === 1 && Number(x) !== 1)
					add('反例', '取 x = −1，平方为 1 且 x ≠ 1。已验证该代入，仍需检查原命题是否限定了正数。', true);
			}
		}
	}
	return { findings, version, target, paths: [...lines.keys()], checked, resolved, omissions, covered,
		incomplete: !!(skipped || snapshot.skipped || snapshot.unreadable || omissions || !lines.size) };
}


export type TestSpec = { kind: 'references' | 'render' | 'manual'; description: string };
export type Measurement = { status: '通过' | '失败' | '未验证'; version: string; note: string };
export type AuditRecord = { spec: TestSpec; before: Audit; after?: Audit; first: Measurement; last?: Measurement };
export function measure(spec: TestSpec, next: Audit, before?: Audit,
	build?: { version: string; status: 'success' | 'error'; mainFile: string }): Measurement {
	const unknown = (note: string): Measurement => ({ version: next.version, status: '未验证', note });
	if (spec.kind === 'manual') return unknown('需要独立复核，未执行文档中的代码。');
	if (spec.kind === 'render') return !build ? unknown('当前版本没有可用编译记录。') :
		{ status: build.status === 'success' ? '通过' : '失败', version: build.version, note: build.mainFile + ' · 仅验证编译状态' };
	if (next.incomplete) return unknown('存在未检查的文件、行或结果。');
	if (!next.checked || before && Object.keys(before.covered).some(path => (next.covered[path] ?? 0) < before.covered[path]))
		return unknown('原检查范围或引用数量减少，需复核变动。');
	return { version: next.version, status: next.resolved === next.checked ? '通过' : '失败',
		note: '索引内可唯一定位 ' + next.resolved + ' / ' + next.checked + ' 处引用，不含文献真实性核验。' };
}
