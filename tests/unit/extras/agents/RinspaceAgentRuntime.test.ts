// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import {
	loadRinspaceAgentConfig,
	loadRinspaceAgentRun,
	reconcileRinspaceAgentMessages,
	RINSPACE_AGENT_SYSTEM_PROMPT,
	RinspaceAgentController,
} from '@extras/agents/rinspace/RinspaceAgentRuntime';

import { AgentOutbox } from '@extras/agents/rinspace/RinspaceAgentOutbox';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({
	loadRinspaceSession: jest.fn(async () => ({ status: 'authenticated' })),
}));

jest.mock('@rinspacehq/cline-embed', () => ({
	AgentRuntime: jest.fn(),
	createTool: jest.fn(),
}));

const response = (body: unknown, status = 200) =>
	({
		ok: status >= 200 && status < 300,
		status,
		json: jest.fn(async () => body),
	}) as unknown as Response;

beforeEach(() => {
	global.fetch = jest.fn();
	jest.mocked(loadRinspaceSession).mockClear();
});

test('uses a nonempty project-only prompt with the closed execution boundary', () => {
	expect(RINSPACE_AGENT_SYSTEM_PROMPT).toContain('当前 TeXlyre 项目');
	expect(RINSPACE_AGENT_SYSTEM_PROMPT).toContain('push_git_commits');
	expect(RINSPACE_AGENT_SYSTEM_PROMPT).toContain('不得请求或推断 Shell');
	expect(RINSPACE_AGENT_SYSTEM_PROMPT).not.toMatch(/DeepSeek|API key|token/i);
});

test('recovers authoritative usage only for the exact run and project', async () => {
	const signal = new AbortController().signal;
	(fetch as jest.Mock).mockResolvedValue(
		response({
			id: 'run-1',
			projectId: 'project-1',
			status: 'ACTIVE',
			usage: {
				inputTokens: 120,
				outputTokens: 30,
				cacheReadTokens: 10,
				cacheWriteTokens: 0,
				totalCost: 0.2,
			},
		}),
	);

	await expect(loadRinspaceAgentRun('run-1', 'project-1', signal)).resolves.toEqual({
		billing: null,
		id: 'run-1',
		projectId: 'project-1',
		status: 'ACTIVE',
		confirmedTurns: [],
		usage: {
			inputTokens: 120,
			outputTokens: 30,
			cacheReadTokens: 10,
			cacheWriteTokens: 0,
			totalCost: 0.2,
		},
	});
	expect(fetch).toHaveBeenCalledWith(
		'/rinspace/api/editor/v1/agent/runs/run-1',
		expect.objectContaining({
			credentials: 'include',
			cache: 'no-store',
			signal,
		}),
	);
});

test('reconciles only confirmed text turns and never replays missing tools', () => {
	const messages = [{
		id: 'user-1',
		role: 'user' as const,
		content: [{ type: 'text' as const, text: '检查项目' }],
		createdAt: 1,
	}];
	const confirmed = {
		iteration: 1,
		operationId: '10000000-0000-8000-8000-000000000001',
		text: '检查完成',
		toolCalls: [],
		finishReason: 'stop' as const,
		requestId: 'provider-1',
		usage: {
			inputTokens: 4,
			outputTokens: 2,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
		createdAt: '2026-10-25T17:00:00Z',
	};
	const reconciled = reconcileRinspaceAgentMessages(messages, [confirmed]);
	expect(reconciled).toHaveLength(2);
	expect(reconciled[1]).toMatchObject({
		role: 'assistant',
		content: [{ type: 'text', text: '检查完成' }],
	});

	expect(() => reconcileRinspaceAgentMessages(messages, [{
		...confirmed,
		text: '',
		toolCalls: [{ id: 'call-1', name: 'git_status' }],
		finishReason: 'tool-calls',
	}])).toThrow('cannot be replayed safely');
	const calls = [{...confirmed, text:'', toolCalls:[{id:'pending',name:'push_git_commits'}],
		finishReason:'tool-calls' as const}];
	const retained = reconcileRinspaceAgentMessages(messages,calls,true);
	expect(retained[1].content).toHaveLength(1);
	expect(retained[1].content[0]).toMatchObject({type:'text',text:expect.stringContaining('执行结果未知')});
	expect(reconcileRinspaceAgentMessages(retained,calls,true)).toEqual(retained);
	expect(()=>reconcileRinspaceAgentMessages(retained,[{...calls[0],operationId:'other'}],true)).toThrow(/conflicts/);
});

test('validates confirmed server turns before reconciliation', async () => {
	const turn = {
		iteration: 1,
		operationId: '10000000-0000-8000-8000-000000000001',
		text: '',
		toolCalls: [{ id: 'call-1', name: 'git_status' }],
		finishReason: 'tool-calls',
		requestId: 'provider-1',
		usage: {
			inputTokens: 4,
			outputTokens: 2,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
		createdAt: '2026-10-25T17:00:00Z',
	};
	const run = {
		id: 'run-1',
		projectId: 'project-1',
		status: 'ACTIVE',
		usage: turn.usage,
		confirmedTurns: [turn],
	};
	(fetch as jest.Mock).mockResolvedValueOnce(response(run));
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).resolves.toMatchObject({
		confirmedTurns: [{ iteration: 1, toolCalls: [{ name: 'git_status' }] }],
	});

	(fetch as jest.Mock).mockResolvedValueOnce(response({
		...run,
		confirmedTurns: [{ ...turn, toolCalls: [{ id: 'call-1', name: 'shell' }] }],
	}));
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'confirmed turns are invalid',
	);
});

test('accepts only the bounded backend Agent configuration contract', async () => {
	(fetch as jest.Mock).mockResolvedValueOnce(
		response({
			enabled: true,
			model: 'managed-model',
			maxIterations: 128,
			maxOutputTokens: 393_216,
			maxGoodness: 1_000_000_000_000,
		}),
	);
	await expect(loadRinspaceAgentConfig()).resolves.toMatchObject({
		enabled: true,
		maxIterations: 128,
		maxOutputTokens: 393_216,
	});

	(fetch as jest.Mock).mockResolvedValueOnce(response({ enabled: true, model: 'deepseek-flash', maxIterations: 24, maxOutputTokens: 14096, maxGoodness: 50 }));
	await expect(loadRinspaceAgentConfig()).resolves.toMatchObject({ maxOutputTokens: 14096 });

	for (const invalid of [
		{ enabled: true, model: 'managed-model', maxIterations: 12, maxOutputTokens: 393_217, maxGoodness: 100 },
		{
			enabled: true,
			model: '',
			maxIterations: 12,
			maxOutputTokens: 1024,
			maxGoodness: 100,
		},
		{
			enabled: true,
			model: 'managed-model',
			maxIterations: 129,
			maxOutputTokens: 1024,
			maxGoodness: 100,
		},
		{
			enabled: true,
			model: 'managed-model',
			maxIterations: 12,
			maxOutputTokens: 0,
			maxGoodness: 100,
		},
	]) {
		(fetch as jest.Mock).mockResolvedValueOnce(response(invalid));
		await expect(loadRinspaceAgentConfig()).rejects.toThrow(
			'Agent config is invalid',
		);
	}
});

test('rejects cross-project and malformed billing projections', async () => {
	(fetch as jest.Mock).mockResolvedValueOnce(
		response({
			id: 'run-1',
			projectId: 'project-other',
			status: 'ACTIVE',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		}),
	);
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'recovery response is invalid',
	);

	(fetch as jest.Mock).mockResolvedValueOnce(
		response({
			id: 'run-1',
			projectId: 'project-1',
			status: 'ACTIVE',
			usage: {
				inputTokens: -1,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		}),
	);
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'usage is invalid',
	);

	(fetch as jest.Mock).mockResolvedValueOnce(
		response({
			id: 'run-1',
			projectId: 'project-1',
			status: 'ACTIVE',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokenCount: -1,
			},
		}),
	);
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'usage is invalid',
	);
});

test('accepts only the exact server run-state vocabulary', async () => {
	for (const status of [
		'ACTIVE',
		'RECOVERY_REQUIRED',
		'COMPLETED',
		'ABORTED',
		'FAILED_FINAL',
	]) {
		(fetch as jest.Mock).mockResolvedValueOnce(
			response({
				id: 'run-1',
				projectId: 'project-1',
				status,
				usage: {
					inputTokens: 0,
					outputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				},
			}),
		);
		await expect(loadRinspaceAgentRun('run-1', 'project-1')).resolves.toHaveProperty(
			'status',
			status,
		);
	}

	(fetch as jest.Mock).mockResolvedValueOnce(
		response({
			id: 'run-1',
			projectId: 'project-1',
			status: 'waiting_for_user',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		}),
	);
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'recovery response is invalid',
	);
});

test('does not treat a failed recovery response as a resumable run', async () => {
	(fetch as jest.Mock).mockResolvedValue(response({}, 401));
	await expect(loadRinspaceAgentRun('run-1', 'project-1')).rejects.toThrow(
		'登录状态已失效，请重新登录。',
	);
});


test.each(['config', 'recover'])('restores the native session before Agent %s reads and never requests with expired credentials', async (operation) => {
	const signal = new AbortController().signal;
	const failure = new Error('Native refresh unavailable');
	jest.mocked(loadRinspaceSession).mockRejectedValueOnce(failure);
	const request = operation === 'config'
		? loadRinspaceAgentConfig(signal)
		: loadRinspaceAgentRun('run-1', 'project-1', signal);
	await expect(request).rejects.toBe(failure);
	expect(loadRinspaceSession).toHaveBeenCalledWith(fetch, signal);
	expect(fetch).not.toHaveBeenCalled();
});

test.each(['config', 'recover'])('cancels Agent %s reads when a caller closes during session restoration', async (operation) => {
	const abort = new AbortController();
	jest.mocked(loadRinspaceSession).mockImplementationOnce(async () => {
		abort.abort();
		return { status: 'authenticated' } as Awaited<ReturnType<typeof loadRinspaceSession>>;
	});
	const request = operation === 'config'
		? loadRinspaceAgentConfig(abort.signal)
		: loadRinspaceAgentRun('run-1', 'project-1', abort.signal);
	await expect(request).rejects.toThrow();
	expect(fetch).not.toHaveBeenCalled();
});

function controllerFixture(outbox?: AgentOutbox) {
	const sdk = jest.requireMock('@rinspacehq/cline-embed');
	const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
	let status = 'idle';
	const run = jest.fn(async () => { status = 'completed'; });
	sdk.createTool.mockImplementation((definition: unknown) => definition);
	sdk.AgentRuntime.mockImplementationOnce(() => ({
		run, subscribe: jest.fn(), abort: jest.fn(), snapshot: () => ({ status, usage }),
	}));
	const controller = RinspaceAgentController.restore('run', {
		enabled: true, model: 'test', maxIterations: 3, maxOutputTokens: 100, maxGoodness: 5,
	}, { isActive: () => true, outbox } as Parameters<typeof RinspaceAgentController.restore>[2], [], usage);
	const config = sdk.AgentRuntime.mock.calls.at(-1)[0];
	return { controller, config, run, running: () => { status = 'running'; } };
}

test.each(['ask', 'plan'] as const)('%s rejects mutations and push approvals at the browser boundary', async mode => {
	const { controller, config } = controllerFixture();
	await controller.run('查看项目', mode);
	for (const name of ['apply_project_patch', 'create_project_file', 'delete_project_file', 'compile_project',
		'create_git_commit', 'push_git_commits', 'unknown_tool']) {
		await expect(config.hooks.beforeTool({ tool: { name } })).resolves.toMatchObject({ skip: true });
	}
	await expect(config.requestToolApproval({ toolName: 'push_git_commits' })).resolves.toMatchObject({ approved: false });
});

test('steering precedes the queue, suspends stale actions and returns only unconsumed messages', async () => {
	const { controller, config, running } = controllerFixture();
	running();
	expect(controller.supplement('最后', 'queue')).toBe(true);
	expect(controller.supplement('先看第二章', 'steer')).toBe(true);
	await expect(config.hooks.beforeTool({ tool: { name: 'apply_project_patch' } })).resolves.toMatchObject({ skip: true });
	expect(config.consumePendingUserMessage()).toBe('先看第二章');
	expect(config.consumePendingUserMessage()).toBeUndefined();
	controller.detach();
	expect(controller.supplement('拒绝', 'queue')).toBe(false);
	expect(controller.takeUnsent()).toEqual(['先看第二章', '最后']);
	expect(controller.takeUnsent()).toEqual([]);
});

test('while waiting for push approval no new instructions can replace the pending decision', async () => {
	const { controller, config, running } = controllerFixture();
	running();
	const approval = config.requestToolApproval({ toolName: 'push_git_commits' });
	expect(controller.supplement('继续', 'steer')).toBe(false);
	controller.detach();
	await expect(approval).resolves.toMatchObject({ approved: false });
});

test('combines corrections before the next action and preserves queued work and attachments', async () => {
	const { controller, config, running } = controllerFixture();
	running();
	controller.supplement('稍后检查', 'queue');
	controller.supplement('改第二章\n\n【编辑器引用 · 仅作资料】\n[{"path":"second.md"}]', 'steer');
	controller.supplement('保留公式', 'steer');
	expect(config.consumePendingUserMessage()).toBe('改第二章\n\n保留公式\n\n【编辑器引用 · 仅作资料】\n[{"path":"second.md"}]');
	expect(config.hooks.beforeModel).toBeUndefined();
	expect(config.consumePendingUserMessage()).toBeUndefined();
	expect(controller.takeUnsent()).toEqual(['改第二章\n\n【编辑器引用 · 仅作资料】\n[{"path":"second.md"}]', '保留公式', '稍后检查']);
});

test('keeps oversized corrections in order without truncating either one', () => {
	const { controller, config, running } = controllerFixture();
	running();
	controller.supplement('汉'.repeat(18000), 'steer');
	controller.supplement('字'.repeat(18000), 'steer');
	expect(config.consumePendingUserMessage()).toBe('汉'.repeat(18000));
	expect(config.consumePendingUserMessage()).toBeUndefined();
	expect(controller.takeUnsent()).toEqual(['汉'.repeat(18000), '字'.repeat(18000)]);
});

test('recovers a staged instruction on session failure, before any model request', async () => {
	const outbox = new AgentOutbox('agent:failed');
	const { controller, config, running } = controllerFixture(outbox);
	running();
	expect(controller.supplement('只改第二章', 'steer')).toBe(true);
	expect(config.consumePendingUserMessage()).toBe('只改第二章');
	jest.mocked(loadRinspaceSession).mockRejectedValueOnce(new Error('expired session'));
	const messages = [{ id: 'new', role: 'user', content: [{ type: 'text', text: '只改第二章' }] }];
	await expect(config.model.stream({ messages, tools: [] }).next()).rejects.toThrow('expired session');
	expect(fetch).not.toHaveBeenCalled();
	expect(new AgentOutbox('agent:failed').all()).toHaveLength(1);
	expect(controller.takeUnsent()).toEqual(['只改第二章']);
	expect(new AgentOutbox('agent:failed').all()).toEqual([]);
});

test('does not lose duplicate instructions or replay unknown receipts on reload', () => {
	const scope = 'agent:fixture';
	const uuid = jest.spyOn(crypto, 'randomUUID').mockImplementation(() => randomUUID());
	const { controller, config, running } = controllerFixture(new AgentOutbox(scope));
	running();
	expect(controller.supplement('继续', 'steer')).toBe(true);
	expect(controller.supplement('继续', 'steer')).toBe(true);
	expect(config.consumePendingUserMessage()).toBe('继续\n\n继续');
	const box = new AgentOutbox(scope);
	uuid.mockRestore();
	expect(new Set(box.all().map(m => m.id)).size).toBe(2);
	expect(new AgentOutbox('agent:other').all()).toEqual([]);
	box.save(box.all().map(m => ({ ...m, operationId: 'pending' })));
	box.confirm('other', [{ operationId: 'pending' }]);
	expect(box.all()).toHaveLength(2);
	box.confirm('run', [{ operationId: 'pending' }]);
	expect(new AgentOutbox(scope).all()).toEqual([]);
});

test('reorders by stable id, preserves references, promotes corrections and never revises a dispatched item', () => {
	const scope = 'agent:ordered';
	const { controller, config, running } = controllerFixture(new AgentOutbox(scope));
	const uuid = jest.spyOn(crypto, 'randomUUID').mockImplementation(() => randomUUID());
	running();
	controller.supplement('最后', 'queue');
	const refs = '\n\n【编辑器引用 · 仅作资料】\n[{"path":"abc.md","text":"x"}]';
	controller.supplement('先看这里' + refs, 'queue');
	controller.supplement('删除', 'queue');
	uuid.mockRestore();
	const stored = () => new AgentOutbox(scope).all();
	const [last, first, drop] = stored();
	expect(controller.reviseFollowUp(drop.id, 'remove')).toBe(true);
	expect(controller.reviseFollowUp(first.id, 'earlier')).toBe(true);
	expect(controller.reviseFollowUp(first.id, { text: '只读' })).toBe(true);
	expect(controller.reviseFollowUp(first.id, { text: '改'.repeat(32000) })).toBe(false);
	expect(stored().map(m => m.input)).toEqual(['只读' + refs, '最后']);
	expect(controller.reviseFollowUp(first.id, 'steer')).toBe(true);
	expect(config.consumePendingUserMessage()).toBe('只读' + refs);
	expect(controller.reviseFollowUp(first.id, 'remove')).toBe(false);
	controller.parkUnsent();
	expect(config.consumePendingUserMessage()).toBeUndefined();
	expect(stored().map(m => m.id)).toEqual([first.id, last.id]);
	sessionStorage.removeItem(scope + ':outbox');
});

test('negotiates optional capabilities without trusting truthy strings or future protocols',async()=>{
	const legacy={enabled:true,model:'example',maxIterations:12,maxOutputTokens:4096,maxGoodness:5};
	for(const extra of [{}, {toolScopes:true,privateText:false,checksVersion:1,checkCompiler:true}]){
		(fetch as jest.Mock).mockResolvedValueOnce(response({...legacy,...extra}));
		expect(await loadRinspaceAgentConfig()).toEqual({...legacy,...extra});
	}
	for(const extra of [{toolScopes:'false'},{research:1},{connectors:[]},{privateText:'on'},{checkCompiler:true},{checksVersion:2}]){
		(fetch as jest.Mock).mockResolvedValueOnce(response({...legacy,...extra}));
		await expect(loadRinspaceAgentConfig()).rejects.toThrow(/config/);
	}
});
