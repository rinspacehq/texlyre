// SPDX-License-Identifier: AGPL-3.0-or-later
import {
	loadRinspaceAgentConfig,
	loadRinspaceAgentRun,
	reconcileRinspaceAgentMessages,
	RINSPACE_AGENT_SYSTEM_PROMPT,
	RinspaceAgentController,
} from '@extras/agents/rinspace/RinspaceAgentRuntime';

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

function controllerFixture() {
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
	}, { isActive: () => true } as Parameters<typeof RinspaceAgentController.restore>[2], [], usage);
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
	expect(controller.takeUnsent()).toEqual(['最后']);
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
