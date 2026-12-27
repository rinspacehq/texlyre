// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitiveData } from './RinspaceAgentPrivacy';
import type { AgentMessage } from '@rinspacehq/cline-embed';
import { splitPrompt, type Reference } from './RinspaceAgentPrompt';

export type Step = {
	id: number; title: string; files: string; check: string;
	selected: boolean; evidence: string; verified: boolean;
};
export type Plan = {
	source: string; constraints: string; steps: Step[]; refs: Reference[];
};
export type Progress = { stepIds: number[]; action: string; blocked?: string };

export function proposal(messages: readonly AgentMessage[]): Plan | undefined {
	const last = messages.at(-1);
	if (last?.role !== 'assistant' || last.content.some(part => part.type === 'tool-call')) return;
	const lines = last.content.flatMap(p => p.type === 'text' ? p.text.split('\n') : []);
	const steps: Step[] = [];
	let constraints = '';
	let code = false;
	for (const line of lines) {
		if (/^\s*(?:~~~|```)/.test(line)) { code = !code; continue; }
		if (code) continue;
		const constraint = line.match(/^\s*(?:\*\*)?约束[：:]\s*(.*)$/);
		if (constraint) constraints = constraint[1].slice(0, 1500);
		const m = line.match(/^\s*(?:\d+[.)、]|[-*]\s+\[[ xX]\])\s*(.+)$/);
		if (!m || steps.length >= 32) continue;
		const [title, files = '', check = ''] = m[1].split(/\s+[|｜]\s+/);
		if (!title.trim()) continue;
		steps.push({
			id: steps.length + 1, title: title.trim().slice(0, 700),
			files: files.replace(/`/g, '').replace(/^(?:无|待定位|-)$/, '').slice(0, 1200),
			check: check.slice(0, 500), selected: true, evidence: '', verified: false,
		});
	}
	if (!steps.length) return;
	const user = [...messages].reverse().find(message => message.role === 'user');
	const refs = user?.content.flatMap(p => p.type === 'text' ? splitPrompt(p.text).refs : []) ?? [];
	return { source: last.id, constraints, steps, refs };
}

export function readPlan(scope: string): Plan | undefined {
	try {
		const saved = JSON.parse(sessionStorage.getItem(scope + ':plan') || 'null');
		if(sensitiveData(saved))return;
		if (typeof saved?.source === 'string' && typeof saved.constraints === 'string' &&
			Array.isArray(saved.steps) && saved.steps.length <= 32 && saved.steps.every((s: Step) =>
				Number.isSafeInteger(s?.id) && typeof s.verified === 'boolean' && typeof s.selected === 'boolean' &&
				[s.title, s.files, s.check, s.evidence].every(value => typeof value === 'string')) &&
			Array.isArray(saved.refs) && saved.refs.every((r: Reference) => typeof r?.path === 'string' &&
				(r.text === undefined || typeof r.text === 'string') &&
				(r.location === undefined || typeof r.location === 'string'))) return saved;
	} catch { /* Storage is optional. */ }
}

export function writePlan(scope: string, plan?: Plan) {
	try {
		if(sensitiveData(plan))return false;
		if (plan) sessionStorage.setItem(scope + ':plan', JSON.stringify(plan));
		else sessionStorage.removeItem(scope + ':plan');
		return true;
	} catch { return false; }
}

const filesOf = (step: Step) => step.files.split(/[,，、]/).map(f => f.trim().replace(/^\//, '')).filter(Boolean);
export const selectedSteps = (plan: Plan) => plan.steps.filter(s => s.selected && !s.verified && s.title.trim());

export function handoff(plan: Plan) {
	const steps = selectedSteps(plan);
	if (!steps.length) return '取消剩余计划。停止写入，列出已做的改动。';
	return [
		'只执行以下选定步骤，忽略此前计划中的其他步骤。先读当前项目，核对修改及验收结果。不可提交或推送。',
		plan.constraints && '约束：' + plan.constraints,
		...steps.map(s => [s.id + '. ' + s.title, s.files && '文件 ' + s.files, s.check && '验收 ' + s.check].filter(Boolean).join(' · ')),
	].filter(Boolean).join('\n');
}

export class PlanRun {
	private excluded = new Set<string>();
	constructor(private plan: Plan) {
		for (const step of plan.steps) if (!selectedSteps(plan).includes(step))
			for (const file of filesOf(step)) this.excluded.add(file);
	}

	narrow(next: Plan) {
		for (const step of this.plan.steps) if (!next.steps.some(s => s.id === step.id))
			for (const file of filesOf(step)) this.excluded.add(file);
		this.plan = next;
	}

	deny(name: string, raw: unknown): string | undefined {
		if (name === 'push_git_commits' || name === 'create_git_commit') return '计划执行不包含提交或推送';
		if (!['apply_project_patch', 'create_project_file', 'delete_project_file', 'rename_project_file'].includes(name)) return;
		const steps = selectedSteps(this.plan);
		if (!steps.length) return '计划已取消，停止写入';
		const args = raw as { path?: string; newPath?: string } | undefined;
		const paths = [args?.path, ...(name === 'rename_project_file' ? [args?.newPath] : [])];
		const allowed = new Set(steps.flatMap(filesOf));
		const scoped = steps.every(s => filesOf(s).length);
		if (paths.some(path => typeof path !== 'string' ||
			(!allowed.has(path.replace(/^\//, '')) && (scoped || this.excluded.has(path.replace(/^\//, ''))))))
			return '文件不在选定计划内，跳过写入';
	}

	targets(path: string): number[] {
		const selected = selectedSteps(this.plan);
		return selected.filter(s => filesOf(s).includes(path) || (!s.files && selected.length === 1)).map(s => s.id);
	}
}
