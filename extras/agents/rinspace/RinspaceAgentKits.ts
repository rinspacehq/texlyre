// SPDX-License-Identifier: AGPL-3.0-or-later
import { byteSize, type Reference } from './RinspaceAgentPrompt';
import type { AgentPreferences } from './RinspaceAgentPreferencesModel';
import { sensitiveData } from './RinspaceAgentPrivacy';

const basic = ['list_project_files', 'read_project_files', 'search_project'];
const evidence = [...basic, 'git_status', 'read_compile_diagnostics'];
const levels = {
	reviewer: evidence,
	bibliography: basic,
	author: [...evidence, 'apply_project_patch', 'compile_project'],
};
export type Level = keyof typeof levels;
export type Kit = {
	id: string; version: number; name: string; scope: string;
	role: Level; summary: string; template: string; detail: string;
};
export type Edition = { kit: Kit; enabled: boolean; previous?: Kit; origin: '内置' | '本机导入' };
export type Instructions = { references: Reference[]; tools?: string[]; version?: string };
const builtins: Kit[] = [
	{ id:'proofread', name:'校对', version:1, scope:'**/*', role:'author',
		summary:'核对行文和符号，保留数学含义', template:'校对{{范围}}。逐处列出需要改动的内容。',
		detail:'保留公式、宏、引文和原有编号，区分笔误与数学问题。只有用户明确要求时修改。' },
	{ id:'lecture', name:'讲义补证', version:1, scope:'**/*', role:'author',
		summary:'列出证明中省略的条件和推导', template:'为{{范围}}补齐证明，保留已有的定理编号。',
		detail:'先核对符号、量词、定义域和前置引理，再逐步推导。对无法证明的部分给出边界和可能反例。' },
	{ id:'summary', name:'摘要', version:1, scope:'**/*', role:'reviewer',
		summary:'按篇幅起草摘要', template:'为{{范围}}起草不超过{{字数}}字的摘要。',
		detail:'说明问题、条件、方法和结论，只使用原文明确支持的信息。' },
	{ id:'review', name:'审稿', version:1, scope:'**/*', role:'reviewer',
		summary:'数学与版面审稿，只读', template:'审阅{{范围}}，列出证据及仍需验证的条件。',
		detail:'逐条标注公式、编号、图表、版面、引用和可疑推导的位置。区分可复现的错误与建议。' },
	{ id:'sources', name:'参考文献', version:1, scope:'**/*', role:'bibliography',
		summary:'只读检查本地文献及引用', template:'核对{{范围}}的文献和引用。',
		detail:'把条目与正文逐一对照，注明来源文件和行号。原始资料缺失时保留缺口。' },
];
const ids = new Set(builtins.map(k => k.id));
function validScope(path: string) {
	return /^[\p{L}\p{N}._*/-]{1,160}$/u.test(path) &&
		path.split('/').every(p => p !== '' && !p.startsWith('.') && (p === '**' || !p.includes('**'))) &&
		path.split('/').filter(p => p === '**').length <= 1;
}
export function applies(pattern: string, path: string) {
	if (!validScope(pattern) || !path || path.split('/').some(p => !p || p.startsWith('.'))) return false;
	const mask = pattern.split('/'), parts = path.split('/');
	const match = (p: string, s: string) => {
		const pieces = p.split('*');
		if (pieces.length === 1) return s === p;
		if (!s.startsWith(pieces[0]) || !s.endsWith(pieces.at(-1)!)) return false;
		let index = pieces[0].length;
		for (const part of pieces.slice(1,-1)) {
			const next = s.indexOf(part, index);
			if (next < 0) return false;
			index = next + part.length;
		}
		return index + pieces.at(-1)!.length <= s.length;
	};
	const nested = mask.indexOf('**');
	if (nested < 0) return mask.length === parts.length && mask.every((p,i) => match(p, parts[i]));
	return parts.length >= mask.length - 1 && mask.every((p,i) => i === nested ||
		match(p, i < nested ? parts[i] : parts[parts.length - mask.length + i]));
}
export function parameters(kit: Kit) {
	return [...new Set(Array.from(kit.template.matchAll(/\{\{([\p{L}\p{N}_]{1,24})\}\}/gu), m => m[1]))];
}
export function expand(kit: Kit, values: Record<string,string>) {
	return kit.template.replace(/\{\{([\p{L}\p{N}_]{1,24})\}\}/gu, (all, key) =>
		Object.hasOwn(values,key) && values[key].trim() ? values[key].trim().slice(0,200) : all);
}

export function parseKit(text: string): Kit {
	if (byteSize(text)>12288) throw new Error('文件过大。');
	const value = JSON.parse(text);
	const keys = 'detail,id,name,role,scope,summary,template,version';
	if (value && typeof value === 'object') {
		const unknown = Object.keys(value).filter(k => !keys.split(',').includes(k));
		if (unknown.length) throw new Error('不支持的字段或能力 · ' + unknown.join('、').slice(0,100));
	}
	if (!value || Object.keys(value).sort().join(',') !== keys || sensitiveData(value) ||
		!Object.entries(value).every(([k,v]) => k === 'version' || typeof v === 'string' && !!v.trim() && v.length<=3000) ||
		!/^[a-z][a-z0-9-]{1,39}$/.test(value.id) || ids.has(value.id) || !validScope(value.scope) ||
		!Number.isSafeInteger(value.version) || value.version < 1 || !Object.hasOwn(levels,value.role) ||
		value.name.length>40 || value.summary.length>140 || parameters(value).length>6)
		throw new Error('无效或不受支持的声明。');
	return value;
}

export function migrateKit(name:string, text:string) {
	return parseKit(JSON.stringify({ id:'imported-notes', version:1, name, scope:'**/*', role:'reviewer',
		summary:'从本地指令迁入，只读', template:'按所附约定审阅{{范围}}。', detail:text }));
}

export function pathRules(text: string, path: string) {
	const winners = new Map<string, { pattern: string; value: string }>();
	const conflicts: string[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		const result = line.trim().match(/^(\S+)\s+([^=\s]{1,48})\s*=\s*(.{1,480})$/u);
		if (!result || !validScope(result[1])) throw new Error('规则格式为 路径 名称=约定。');
		const [,pattern,key,value] = result;
		if (!applies(pattern,path)) continue;
		const old = winners.get(key);
		if (old && old.value !== value) conflicts.push(key + ' · ' + pattern + ' 覆盖 ' + old.pattern);
		winners.set(key,{pattern,value});
	}
	return { conflicts, items:Array.from(winners, ([key,{pattern,value}]) => ({pattern,key,value})) };
}


const builtin = (): Edition[] => builtins.map(kit => ({ kit, origin:'内置', enabled:true }));
const names: Record<Level, string> = { reviewer:'只读审稿', bibliography:'文献核对', author:'正文编辑' };
export function describeRole(kit: Kit) {
	return names[kit.role] + ' · ' + (kit.role === 'author' ? '读项目、改正文和编译' :
		kit.role === 'bibliography' ? '列出、检索和阅读文件' : '阅读文件、差异和诊断');
}
export class WritingKits {
	editions = builtin();
	rules = '';
	selected = '';
	private pinned?: string;
	private target?: string;
	private active?: Kit;
	private denied = false;
	private readonly key: string;
	private readonly pinKey?: string;
	constructor(scope: string, draftScope?: string) {
		this.key = scope + ':kits-v1';
		this.reload();
		if (!draftScope) return;
		this.pinKey = draftScope + ':kit-pin';
		try {
			const raw = sessionStorage.getItem(this.pinKey);
			if (!raw) return;
			const data = JSON.parse(raw);
			if (!data || typeof data.kit !== 'string' || typeof data.id !== 'string' || !data.id ||
				!Number.isSafeInteger(data.until) || data.until <= Date.now() ||
				(data.target !== undefined && typeof data.target !== 'string') || sensitiveData(data)) throw new Error();
			this.selected = data.id;
			this.pinned = data.kit;
			this.target = data.target;
		} catch { this.selected = 'unavailable'; }
	}
	get stale() {
		return !!this.selected && !this.editions.some(e=>e.enabled && e.kit.id === this.selected && JSON.stringify(e.kit) === this.pinned);
	}
	reload() {
		try {
			const raw = localStorage.getItem(this.key);
			if (!raw) { this.editions = builtin(); this.rules = ''; return; }
			const parsed = JSON.parse(raw);
			if (parsed.schema !== 1 || !Array.isArray(parsed.user) || parsed.user.length>12 || !Array.isArray(parsed.disabled) ||
				typeof parsed.rules !== 'string' || byteSize(parsed.rules)>3072 || sensitiveData(parsed)) throw new Error();
			pathRules(parsed.rules, '');
			this.rules = parsed.rules;
			const all = builtin();
			for (const item of parsed.user) {
				const kit = parseKit(JSON.stringify(item.kit));
				const previous = item.previous ? parseKit(JSON.stringify(item.previous)) : undefined;
				if (previous && previous.id !== kit.id || all.some(e => e.kit.id === kit.id)) throw new Error();
				all.push({ kit, previous, enabled: false, origin:'本机导入' });
			}
			this.editions = all.map(e => ({ ...e, enabled: !parsed.disabled.includes(e.kit.id) }));
		} catch {
			this.rules = '';
			this.editions = builtin().map(e => ({ ...e, enabled:false }));
		}
	}
	private save(values: Edition[], rules = this.rules) {
		const data = { schema:1, rules, disabled:values.filter(e => !e.enabled).map(e => e.kit.id),
			user: values.filter(e => e.origin==='本机导入').map(({kit,previous}) => ({kit,previous})) };
		if (data.user.length>12 || byteSize(rules)>3072 || sensitiveData(data)) throw new Error('内容过长或包含凭据。');
		pathRules(rules, '');
		localStorage.setItem(this.key, JSON.stringify(data));
		this.editions = values;
		this.rules = rules;
		if (this.active && !this.enabled(this.active)) this.denied = true;
	}
	private enabled(kit: Kit) {
		return this.editions.some(e => e.enabled && e.kit.id===kit.id && JSON.stringify(e.kit)===JSON.stringify(kit));
	}
	configure(rules: string) { this.save(this.editions, rules); }
	install(candidate: Kit) {
		const kit = parseKit(JSON.stringify(candidate));
		const prior = this.editions.find(e => e.kit.id === kit.id)?.kit;
		if (prior && kit.version <= prior.version) throw new Error('只能安装新版本。');
		this.save([...this.editions.filter(e => e.kit.id !== kit.id),
			{ kit, previous: prior, enabled:false, origin:'本机导入' }]);
	}
	change(id: string, op:'remove' | 'toggle' | 'revert') {
		this.save(this.editions.flatMap(e => {
			if (e.kit.id !== id) return [e];
			if (op === 'toggle') return [{ ...e, enabled: !e.enabled }];
			if (op === 'remove' && e.origin !== '内置') return [];
			return e.previous ? [{ ...e, kit:e.previous, previous:e.kit, enabled:false }] : [e];
		}));
	}
	select(id:string, path:string, limitToFile = false) {
		const next = this.editions.find(e => e.kit.id === id);
		if (id && !this.editions.some(e => e.enabled && e.kit.id===id && applies(e.kit.scope,path)))
			throw new Error('该技能未启用或范围不匹配。');
		const pin = next && JSON.stringify(next.kit);
		if (this.pinKey) {
			try {
				if (next) sessionStorage.setItem(this.pinKey, JSON.stringify({id, kit:pin,
					target:limitToFile ? path : undefined, until:Date.now()+7*86400000}));
				else sessionStorage.removeItem(this.pinKey);
			} catch { throw new Error('无法保存技能范围，请检查会话存储。'); }
		}
		this.selected = id;
		this.pinned = pin;
		this.target = limitToFile ? path : undefined;
	}
	begin(path:string, mode:string, preferences?:AgentPreferences): Instructions {
		this.reload();
		const selected = this.editions.find(e => e.kit.id === this.selected);
		const kit = selected?.kit;
		this.active = kit;
		this.denied = !!this.selected && (!selected?.enabled || !kit || this.pinned !== JSON.stringify(kit) ||
			!!this.target && this.target !== path || !applies(kit.scope,path));
		if (this.denied) throw new Error('技能或适用文件已经变化，请重新核对。');
		const rules = pathRules(this.rules, path).items.map(({ pattern,key,value }) =>
			({ path:'路径规范 · ' + pattern, text:key + ' = ' + value }));
		preferences?.reload();
		const references = preferences?.resolve(rules).refs ?? rules;
		if (!kit) return { references };
		references.push({ path: selected!.origin + ' · ' + kit.name + ' v' + kit.version, text:kit.detail });
		return { references, version:kit.id + '@' + kit.version,
			tools: levels[kit.role].filter(t => mode === 'edit' || evidence.includes(t)) };
	}
	deny(name:string, input:unknown) {
		if (this.denied) return '技能已停用。';
		const kit = this.active;
		if (!kit) return;
		this.reload();
		if (!this.enabled(kit)) { this.denied = true; return '技能版本或权限已变化。'; }
		if (!levels[kit.role].includes(name)) return '当前角色没有此操作权限。';
		if (name === 'apply_project_patch') {
			const path = (input as {path?:unknown})?.path;
			if (typeof path !== 'string' || this.target && this.target !== path.replace(/^\//,'') || !applies(kit.scope, path.replace(/^\//,''))) return '文件超出当前角色的适用范围。';
		}
	}
}
