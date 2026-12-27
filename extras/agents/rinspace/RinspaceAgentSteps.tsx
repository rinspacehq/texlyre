// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Plan, type Progress, selectedSteps, type Step } from './RinspaceAgentPlan';

export function AgentSteps({ plan, candidate, progress, disabled, canExecute, update, execute }: {
	plan?: Plan; candidate?: Plan; progress?: Progress; disabled: boolean;
	canExecute: boolean; update: (plan?: Plan) => void; execute: () => void;
}) {
	if (!plan && !candidate) return null;
	const save = candidate && candidate.source !== plan?.source && <button type="button" disabled={disabled}
		onClick={() => update(candidate)}>{plan ? '用新回答替换计划' : '保存为计划'}</button>;
	if (!plan) return <div className="lin-pending">{save}</div>;
	const change = (step: Step, edit: Partial<Step>) => update({
		...plan, steps: plan.steps.map(s => s !== step ? s : { ...s, verified: false, ...edit }),
	});
	return <details className="lin-review lin-steps" open>
		<summary>计划 · 已核对 {plan.steps.filter(s => s.verified).length} / {plan.steps.length}
			{progress && ' · ' + (progress.blocked || progress.action)}</summary>
		<label>约束<textarea rows={2} aria-label="计划约束" disabled={disabled} value={plan.constraints} maxLength={1500}
			onChange={e => update({ ...plan, constraints: e.target.value, steps: plan.steps.map(s => ({ ...s, verified: false })) })} /></label>
		{plan.refs.map((r, i) => <button type="button" key={i} title={r.text} disabled={disabled}
			onClick={() => update({ ...plan, refs: plan.refs.filter((_, n) => n !== i) })}>{r.path} ×</button>)}
		{plan.steps.map((step, index) => <section key={step.id}>
			<header>
				<label><input type="checkbox" checked={step.selected && !step.verified} disabled={disabled || step.verified}
					aria-label={'选择第 ' + (index + 1) + ' 步'} onChange={e => change(step, { selected: e.target.checked })} />
					{index + 1}. {step.verified ? '已核对' : progress?.stepIds.includes(step.id) ? progress.action : '待核对'}</label>
				<button type="button" disabled={disabled && !progress} onClick={() => update({
					...plan, steps: plan.steps.filter(s => s !== step),
				})}>移除步骤</button>
			</header>
			<input aria-label="步骤" value={step.title} disabled={disabled} maxLength={700} onChange={e => change(step, { title: e.target.value })} />
			<details><summary>{step.files || '按项目内容定位'} · {step.check || '验收条件'}</summary>
				<label>目标文件<input disabled={disabled} value={step.files} maxLength={1200}
					onChange={e => change(step, { files: e.target.value })} /></label>
				<label>验收条件<input disabled={disabled} value={step.check} maxLength={500}
					onChange={e => change(step, { check: e.target.value })} /></label>
				<label>核对记录<textarea rows={2} disabled={disabled} value={step.evidence} maxLength={1600}
					onChange={e => change(step, { evidence: e.target.value })} /></label>
				<button type="button" disabled={disabled || !step.evidence.trim() || !step.check.trim()}
					onClick={() => change(step, { verified: !step.verified })}>{step.verified ? '重新核对' : '我已核对'}</button>
			</details>
		</section>)}
		<button type="button" disabled={disabled || plan.steps.length >= 32} onClick={() => update({
			...plan, steps: [...plan.steps, { id: Math.max(0, ...plan.steps.map(s => s.id)) + 1,
				title: '', files: '', selected: true, check: '', verified: false, evidence: '' }],
		})}>添加步骤</button>
		<button type="button" disabled={disabled || !canExecute || !selectedSteps(plan).length} onClick={execute}>执行选中步骤</button>
		<button type="button" disabled={disabled} onClick={() => update()}>移除计划</button>
		{save}
	</details>;
}
