// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { AgentMessage } from '@rinspacehq/cline-embed';
import { handoff, proposal, PlanRun, readPlan, writePlan, type Plan } from '@extras/agents/rinspace/RinspaceAgentPlan';
import { AgentSteps } from '@extras/agents/rinspace/RinspaceAgentSteps';
import { withReferences } from '@extras/agents/rinspace/RinspaceAgentPrompt';
import { discussionLines, forkAt } from '@extras/agents/rinspace/RinspaceAgentArchive';

const refs = [{ path: 'book.md', text: '目录' }];
const messages: AgentMessage[] = [
	{ role: 'user', id: 'u', createdAt: 1, content: [{ type: 'text', text: withReferences('先调查', refs) }] },
	{ role: 'assistant', id: 'a', createdAt: 2, content: [{ type: 'text',
		text: '约束：保留公式\n1. 改第一章 | A.md | 编译\n2. 改第二章 | B.md | 公式不变\n~~~\n3. 代码块\n~~~' }] },
];

test('handoff preserves the chosen steps and constraints, scope shrinks before the next write', () => {
	const plan = proposal(messages)!;
	expect(plan.steps).toHaveLength(2);
	expect(plan.refs).toEqual(refs);
	const run = new PlanRun(plan);
	expect(run.deny('apply_project_patch', { path: 'A.md' })).toBeUndefined();
	const next = { ...plan, steps: plan.steps.slice(1) };
	run.narrow(next);
	expect(handoff(next)).toContain('保留公式');
	expect(handoff(next)).not.toContain('第一章');
	for (const name of ['apply_project_patch', 'delete_project_file', 'create_project_file']) {
		expect(run.deny(name, { path: '/A.md' })).toBeTruthy();
		expect(run.deny(name, { path: 'B.md' })).toBeUndefined();
	}
	expect(run.deny('rename_project_file', { path: 'B.md', newPath: 'A.md' })).toBeTruthy();
	expect(run.deny('create_git_commit', {})).toBeTruthy();
	expect(run.deny('push_git_commits', {})).toBeTruthy();
	expect(run.targets('B.md')).toEqual([2]);
	run.narrow({ ...plan, steps: [] });
	expect(run.deny('apply_project_patch', { path: 'B.md' })).toBeTruthy();
});

test('retain plan on reload without ticking anything until an explicit check and invalidate edits', () => {
	const scope = 'test-plan';
	const Harness = () => {
		const [plan, set] = useState<Plan | undefined>(proposal(messages));
		return <AgentSteps disabled={false} canExecute plan={plan} execute={jest.fn()} update={p => { set(p); writePlan(scope, p); }} />;
	};
	render(<Harness />);
	fireEvent.click(screen.getAllByText('移除步骤')[0]);
	expect(readPlan(scope)?.steps).toHaveLength(1);
	expect(readPlan(scope + 'elsewhere')).toBeUndefined();
	expect(screen.getByText('我已核对')).toBeDisabled();
	fireEvent.change(screen.getByLabelText('核对记录'), { target: { value: '编译前后公式一致' } });
	expect(readPlan(scope)?.steps[0].verified).toBe(false);
	fireEvent.click(screen.getByText('我已核对'));
	expect(readPlan(scope)?.steps[0].verified).toBe(true);
	expect(screen.getByText('执行选中步骤')).toBeDisabled();
	fireEvent.change(screen.getByLabelText('步骤'), { target: { value: '检查注释' } });
	expect(readPlan(scope)?.steps[0].verified).toBe(false);
	writePlan(scope);
});

test('a fork only carries visible evidence up to the selected turn', () => {
	const lines = discussionLines([...messages, { id: 'z', createdAt: 3, role: 'assistant',
		content: [{ type: 'reasoning', text: 'hidden' }] }]);
	expect(lines).toHaveLength(2);
	const seed = forkAt({ id: 'main', time: 1, lines }, 0, false);
	expect(seed.prompt).toBe('先调查');
	expect(seed.refs).toEqual(refs);
	expect(JSON.stringify(seed)).not.toContain('第二章');
});
