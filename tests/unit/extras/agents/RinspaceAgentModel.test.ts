// SPDX-License-Identifier: AGPL-3.0-or-later
import { ReadableStream } from 'node:stream/web';
import { webcrypto } from 'node:crypto';
import type { AgentMessage, AgentModelEvent } from '@rinspacehq/cline-embed';

import { RinspaceAgentModel, repeatedSearch } from '@extras/agents/rinspace/RinspaceAgentModel';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({
	loadRinspaceSession: jest.fn(),
}));

const response = (
	body: string,
	status = 200,
	contentLength: string | null = null,
): Response =>
	({
		ok: status >= 200 && status < 300,
		status,
		headers: { get: jest.fn(() => contentLength) },
		text: jest.fn(async () => body),
	}) as unknown as Response;

const collect = async (model: RinspaceAgentModel, signal?: AbortSignal) => {
	const events: AgentModelEvent[] = [];
	for await (const event of model.stream({ messages: [], tools: [], signal })) {
		events.push(event);
	}
	return events;
};

beforeEach(() => {
	jest.clearAllMocks();
	jest.mocked(crypto.subtle.digest).mockImplementation(
		(algorithm, data) => webcrypto.subtle.digest(algorithm, ArrayBuffer.isView(data)
			? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
			: new Uint8Array(data)),
	);
	jest.mocked(loadRinspaceSession).mockResolvedValue({
		status: 'authenticated',
		csrfToken: 'csrf-proof',
		user: { id: 'actor-1', sessionEpoch: 1, identityVersion: 1 },
		currentSession: { sid: 'session-1', version: 1 },
	});
	global.fetch = jest.fn();
});

test('projects one bounded validated turn and forwards the cancellation signal', async () => {
	const controller = new AbortController();
	(fetch as jest.Mock).mockResolvedValue(
		response(
			JSON.stringify({
				text: '完成',
				toolCalls: [{ id: 'call-1', name: 'read_project_files', input: { files: [] } }],
				finishReason: 'tool-calls',
				requestId: 'receipt-1',
				usage: {
					inputTokens: 8,
					outputTokens: 3,
					cacheReadTokens: 2,
					cacheWriteTokens: 0,
				},
			}),
		),
	);

	await expect(collect(new RinspaceAgentModel('run/1'), controller.signal)).resolves.toEqual([
		{ type: 'text-delta', text: '完成' },
		{
			type: 'tool-call-delta',
			toolCallId: 'call-1',
			toolName: 'read_project_files',
			input: { files: [] },
		},
		{
			type: 'usage',
			usage: {
				inputTokens: 8,
				outputTokens: 3,
				cacheReadTokens: 2,
				cacheWriteTokens: 0,
			},
		},
		{ type: 'finish', reason: 'tool-calls', requestId: 'receipt-1' },
	]);
	expect(fetch).toHaveBeenCalledWith(
		'/rinspace/api/editor/v1/agent/runs/run%2F1/turns',
		expect.objectContaining({
			method: 'POST',
			credentials: 'include',
			signal: controller.signal,
			headers: expect.objectContaining({ 'X-Rinspace-CSRF': 'csrf-proof' }),
		}),
	);
	const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body as string);
	expect(body.operationKey).toMatch(
		/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
	);
});

test('reuses one operation key for an exact turn across retries and reloads', async () => {
	(fetch as jest.Mock).mockResolvedValue(
		response(
			JSON.stringify({
				text: 'done',
				finishReason: 'stop',
				requestId: 'receipt-stable',
				usage: {
					inputTokens: 1,
					outputTokens: 1,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				},
			}),
		),
	);

	await collect(new RinspaceAgentModel('run-stable'));
	await collect(new RinspaceAgentModel('run-stable'));
	await collect(new RinspaceAgentModel('run-other'));
	const bodies = (fetch as jest.Mock).mock.calls.map((call) =>
		JSON.parse(call[1].body as string),
	);
	expect(bodies[0].operationKey).toBe(bodies[1].operationKey);
	expect(bodies[0].operationKey).not.toBe(bodies[2].operationKey);
});

const invalidResponses: Array<[string, unknown, string]> = [
	[
		'undeclared tool',
		{
			toolCalls: [{ id: 'call-1', name: 'shell', input: {} }],
			finishReason: 'tool-calls',
			requestId: 'receipt-shell',
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent tool call is invalid',
	],
	[
		'non-object tool input',
		{
			toolCalls: [{ id: 'call-1', name: 'read_project_files', input: [] }],
			finishReason: 'tool-calls',
			requestId: 'receipt-array',
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent tool call is invalid',
	],
	[
		'inconsistent stop reason',
		{
			toolCalls: [{ id: 'call-1', name: 'read_project_files', input: {} }],
			finishReason: 'stop',
			requestId: 'receipt-stop',
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent finish reason is inconsistent',
	],
	[
		'oversized tool ID',
		{
			toolCalls: [
				{ id: `call-${'x'.repeat(124)}`, name: 'read_project_files', input: {} },
			],
			finishReason: 'tool-calls',
			requestId: 'receipt-oversized-call',
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent tool call is invalid',
	],
	[
		'duplicate tool IDs',
		{
			toolCalls: [
				{ id: 'same', name: 'read_project_files', input: {} },
				{ id: 'same', name: 'git_status', input: {} },
			],
			finishReason: 'tool-calls',
			requestId: 'receipt-duplicate',
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent tool call is invalid',
	],
	[
		'negative usage',
		{
			text: 'done',
			finishReason: 'stop',
			requestId: 'receipt-negative',
			usage: {
				inputTokens: -1,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent usage is invalid',
	],
	[
		'unknown finish reason',
		{
			finishReason: 'unknown',
			requestId: 'receipt-unknown',
			usage: {
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		},
		'Agent finish reason is invalid',
	],
];

test.each(invalidResponses)('rejects %s before it enters the Agent runtime', async (_label, body, error) => {
	(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify(body)));
	await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow(error);
});

test('rejects declared and actual oversized responses plus malformed JSON', async () => {
	const model = new RinspaceAgentModel('run-1');
	const declared = response('{}', 200, String(8 * 1024 * 1024 + 1));
	(fetch as jest.Mock).mockResolvedValueOnce(declared);
	await expect(collect(model)).rejects.toThrow('response exceeds the browser limit');
	expect(declared.text).not.toHaveBeenCalled();

	(fetch as jest.Mock).mockResolvedValueOnce(
		response(JSON.stringify({ text: 'x'.repeat(8 * 1024 * 1024) })),
	);
	await expect(collect(model)).rejects.toThrow('response exceeds the browser limit');

	(fetch as jest.Mock).mockResolvedValueOnce(response('{'));
	await expect(collect(model)).rejects.toThrow('response is not valid JSON');
});

test('surfaces policy failures and marks temporary failures for an idempotent retry', async () => {
	const errors = [
		[401, '{"code":"UNAUTHENTICATED"}', '登录状态已失效，请重新登录。'],
		[402, '{}', '琳任务执行失败 (402)'],
		[429, '{"code":"POLICY_LIMIT"}', '本次任务已达到使用上限，请检查琳的使用策略。'],
		[402, '{"code":"INSUFFICIENT_BALANCE"}', '善功余额不足，暂时无法继续。'],
		[429, '{"code":"DAILY_LIMIT"}', '今日琳的使用额度已用完，请明天再试。'],
		[429, '{"code":"TASK_BUDGET_LIMIT"}', '本次任务的善功预算已用完，请开始新任务。'],
		[422, '{"code":"CONTEXT_LIMIT"}', '本次任务的上下文已满，请新建任务继续。'],
	] as const;
	for (const [status, body, message] of errors) {
		(fetch as jest.Mock).mockResolvedValueOnce(response(body, status));
		await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow(
			message,
		);
	}
	expect(fetch).toHaveBeenCalledTimes(errors.length);

	(fetch as jest.Mock).mockResolvedValueOnce(response('{}', 503));
	await expect(collect(new RinspaceAgentModel('run-1'))).resolves.toEqual([
		{
			type: 'finish',
			reason: 'error',
			error: '琳暂时不可用，请稍后再试。',
			errorClass: 'unknown',
			errorRetryable: true,
		},
	]);

	(fetch as jest.Mock).mockRejectedValueOnce(new TypeError('offline'));
	await expect(collect(new RinspaceAgentModel('run-1'))).resolves.toEqual([
		{
			type: 'finish',
			reason: 'error',
			error: '连接琳时网络出错，请稍后再试。',
			errorClass: 'unknown',
			errorRetryable: true,
		},
	]);

	const interrupted = response('{}');
	jest.mocked(interrupted.text).mockRejectedValueOnce(new TypeError('closed'));
	(fetch as jest.Mock).mockResolvedValueOnce(interrupted);
	await expect(collect(new RinspaceAgentModel('run-1'))).resolves.toEqual([
		{
			type: 'finish',
			reason: 'error',
			error: '琳的回复中断了，请稍后再试。',
			errorClass: 'unknown',
			errorRetryable: true,
		},
	]);
	expect(fetch).toHaveBeenCalledTimes(errors.length + 3);
});


test('accepts a long Unicode reply and preserves it in the next turn history', async () => {
	const text = '中文公式 $x^2$\n'.repeat(9000);
	(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
		text, finishReason: 'stop', requestId: 'long-reply',
		usage: { inputTokens: 1, outputTokens: 24000, cacheReadTokens: 0, cacheWriteTokens: 0 },
	})));
	const model = new RinspaceAgentModel('run-long');
	const events = await collect(model);
	expect(events[0]).toEqual({ type: 'text-delta', text });
	for await (const _event of model.stream({
		messages: [{ id: 'long', createdAt: 1, role: 'assistant', content: [{ type: 'text', text }] }], tools: [],
	})) { /* consume the validated response */ }
	const body = JSON.parse((fetch as jest.Mock).mock.calls[1][1].body as string);
	expect(body.messages).toEqual([{ role: 'assistant', content: [{ type: 'text', text }] }]);
});

test('read-only requests retain edit history and deduplicate numbered read output', async () => {
	(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
		text:'解释', finishReason:'stop', requestId:'r2',
		usage:{inputTokens:8,outputTokens:3,cacheReadTokens:0,cacheWriteTokens:0},
	})));
	const model = new RinspaceAgentModel('run', () => 'ask');
	for await (const _ of model.stream({messages: [
		{role:'tool',id:'t1',createdAt:1,content:[
			{type:'tool-result',toolName:'apply_project_patch',toolCallId:'edit',output:{ok:true}},
			{type:'tool-result',toolName:'read_project_files',toolCallId:'read',output:{files:[{content:'文字',numberedContent:'1 | 文字'}]}},
		]},
	],tools: []})) { /* drain response */ }
	const req = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
	expect(req.readOnly).toBe(true);
	expect(req.messages[0].content[0].toolName).toBe('apply_project_patch');
	expect(req.messages[0].content[1].output.files[0]).toEqual({numberedContent: '1 | 文字'});
});

test('keeps project hints stable across retries and leaves a full user instruction intact', async () => {
	const workspace = jest.fn(async () => '{"active":"chapters/intro.md"}');
	const model = new RinspaceAgentModel('run', () => 'edit', workspace);
	(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
		text: '完成', finishReason: 'stop', requestId: 'r',
		usage: { inputTokens: 8, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
	})));
	const user = (id: string, text: string) => ({ id, role: 'user' as const, createdAt: 1, content: [{ type: 'text' as const, text }] });
	const first = user('u1', '直接修改证明');
	for (const messages of [[first], [first], [first, user('u2', 'x'.repeat(65536))]]) {
		for await (const _ of model.stream({ messages, tools: [] })) { /* collect requests */ }
	}
	const [a, b, c] = (fetch as jest.Mock).mock.calls.map(([, options]) => JSON.parse(options.body));
	expect(a).toEqual(b);
	expect(a.messages[0].content.at(-1).text).toContain('chapters/intro.md');
	expect(first.content).toHaveLength(1);
	expect(c.messages[1].content).toEqual(user('u2', 'x'.repeat(65536)).content);
	expect(workspace).toHaveBeenCalledTimes(2);
});

test.each([
	[200, 'confirmed'], [401, 'rejected'], [402, 'rejected'], [422, 'rejected'],
	[429, 'rejected'], [409, 'unknown'], [503, 'unknown'], [0, 'unknown'],
] as const)('reports delivery only with matching evidence for HTTP %i', async (status, state) => {
	const delivered = jest.fn();
	const model = new RinspaceAgentModel('run-1', () => 'edit', undefined, delivered);
	if (!status) (fetch as jest.Mock).mockRejectedValue(new TypeError('offline'));
	else (fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
		text: '收到', finishReason: 'stop', requestId: 'receipt',
		usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
	}), status));
	const run = async () => {
		for await (const _ of model.stream({
			messages: [{ id: 'u2', createdAt: 1, role: 'user', content: [{ type: 'text', text: '保留公式' }] }], tools: [],
		})) { /* drain response */ }
	};
	if (status >= 400 && status < 500) await expect(run()).rejects.toThrow();
	else await run();
	const request = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
	expect(delivered.mock.calls.map(([v]) => v)).toEqual([
		{ type: 'prepare', id: 'u2' },
		{ type: 'dispatch', id: 'u2', operationId: request.operationKey },
		...(state === 'unknown' ? [] : [{ type: state, id: 'u2' }]),
	]);
});

test('recovers a confirmed reply without posting the turn a second time', async () => {
	const recover = jest.fn(async () => ({
		text: '已核对', finishReason: 'stop' as const, requestId: 'receipt',
		usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
	}));
	const model = new RinspaceAgentModel('run', undefined, undefined, undefined, undefined, recover);
	(fetch as jest.Mock).mockRejectedValueOnce(new TypeError('response lost'));
	await collect(model);
	expect(recover).not.toHaveBeenCalled();
	const events = await collect(model);
	const key = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body).operationKey;
	expect(recover).toHaveBeenCalledWith(key, undefined);
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(events[0]).toEqual({ type: 'text-delta', text: '已核对' });
	expect(events.at(-1)).toMatchObject({ reason: 'stop', requestId: 'receipt' });
});

test('does not post again if the pending operation cannot be checked', async () => {
	const model = new RinspaceAgentModel('run', undefined, undefined, undefined, undefined,
		async () => { throw new Error('receipt lookup offline'); });
	(fetch as jest.Mock).mockResolvedValueOnce(response('{}', 503));
	await collect(model);
	await expect(collect(model)).rejects.toThrow('receipt lookup offline');
	expect(fetch).toHaveBeenCalledTimes(1);
});

test('removing an attachment and the project outline affects only future instructions, not pending retries', async () => {
	const { withReferences, referenceKey } = await import('@extras/agents/rinspace/RinspaceAgentPrompt');
	const policy = { exclusions: new Set<string>(), outline: true };
	const model = new RinspaceAgentModel('run-1', () => 'ask', async () => 'current-outline',
		undefined, undefined, undefined, policy);
	const ref = { path: 'a.md', text: 'sensitive excerpt' };
	const message = (id: string, text: string) => ({ id, createdAt: 1, role: 'user' as const,
		content: [{ type: 'text' as const, text }] });
	const first = message('1', withReferences('检查', [ref]));
	(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
		text: '已核对', finishReason: 'stop', requestId: 'receipt-1',
		usage: { inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
	})));
	const send = async (messages: ReturnType<typeof message>[]) => {
		for await (const _ of model.stream({ messages, tools: [] })) { /* drain */ }
		return (fetch as jest.Mock).mock.calls.at(-1)[1].body as string;
	};
	const initial = await send([first]);
	expect(initial).toContain('sensitive excerpt');
	expect(initial).toContain('current-outline');
	policy.exclusions.add(referenceKey(ref));
	policy.outline = false;
	expect(await send([first])).toEqual(initial);
	const next = await send([first, message('2', '继续')]);
	expect(next).not.toContain('sensitive excerpt');
	expect(next).not.toContain('current-outline');
	expect(next).toContain('检查');
	expect(first.content[0].text).toContain('sensitive excerpt');
});

test('a temporary throttle respects retry-after, can be cancelled and does not start a second request', async () => {
	const limited = response('{"code":"RATE_LIMITED"}', 429);
	jest.mocked(limited.headers.get).mockImplementation(key => key === 'Retry-After' ? '15' : null);
	(fetch as jest.Mock).mockResolvedValueOnce(limited);
	const model = new RinspaceAgentModel('run-1');
	await expect(collect(model)).resolves.toMatchObject([{ type: 'finish', reason: 'error', errorRetryable: true }]);
	const controller = new AbortController();
	const pending = collect(model, controller.signal);
	await new Promise(resolve => setTimeout(resolve, 20));
	controller.abort();
	await expect(pending).rejects.toThrow();
	expect(fetch).toHaveBeenCalledTimes(1);
});

test('a confirmed quota denial cannot be made retryable by an intermediate retry header', async () => {
	for (const code of ['DAILY_LIMIT', 'POLICY_LIMIT', 'TASK_BUDGET_LIMIT']) {
		const limited = response(JSON.stringify({ code }), 429);
		jest.mocked(limited.headers.get).mockImplementation(key => key === 'Retry-After' ? '1' : null);
		(fetch as jest.Mock).mockResolvedValueOnce(limited);
		await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow();
	}
	expect(fetch).toHaveBeenCalledTimes(3);
});


test('blocks a restored controller after an account switch before reading the project or sending text',async()=>{
	const outline=jest.fn(async()=>'synthetic');
	const model=new RinspaceAgentModel('run',()=> 'ask',outline,undefined,undefined,undefined,undefined,undefined,undefined,'actor-2');
	await expect(collect(model)).rejects.toThrow('登录账号已切换');
	expect(outline).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
});

test('a reported service failure ends the operation without a retryable disconnect', async () => {
	(fetch as jest.Mock).mockImplementationOnce(async (_url: string, init: RequestInit) => {
		const operationId = JSON.parse(String(init.body)).operationKey;
		const frames = [
			{ operationId, seq: 1, phase: 'dispatch' },
			{ operationId, seq: 2, error: 'DEPENDENCY_UNAVAILABLE', status: 503 },
		];
		return {
			...response('', 200, 'application/x-ndjson'),
			body: new ReadableStream({
				start(controller) {
					for (const frame of frames) controller.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n'));
					controller.close();
				},
			}),
		};
	});
	await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow('琳暂时不可用，请稍后再试。');
	expect(fetch).toHaveBeenCalledTimes(1);
});

const rotatedLogin = () => ({
	status: 'authenticated' as const,
	csrfToken: 'next-proof',
	user: { id: 'actor-1', sessionEpoch: 1, identityVersion: 1 },
	currentSession: { sid: 'session-1', version: 2 },
});

const expireBeforeDispatch = (next: typeof loadRinspaceSession) => {
	jest.mocked(loadRinspaceSession)
		.mockResolvedValueOnce({ ...rotatedLogin(), csrfToken: 'first-proof', currentSession: { sid: 'session-1', version: 1 } })
		.mockImplementationOnce(next);
	(fetch as jest.Mock).mockResolvedValueOnce(response('{}', 401));
};

test('resumes an explicitly rejected turn once after rotation without another instruction or operation', async () => {
	expireBeforeDispatch(async () => rotatedLogin());
	(fetch as jest.Mock).mockResolvedValueOnce(response(JSON.stringify({
		text: '已补齐', finishReason: 'stop', requestId: 'receipt',
		usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
	})));
	const delivery = jest.fn();
	const model = new RinspaceAgentModel('run-1', () => 'edit', undefined, delivery);
	const controller = new AbortController();
	const events: AgentModelEvent[] = [];
	for await (const e of model.stream({
		messages: [{ id: 'user-1', role: 'user', createdAt: 1, content: [{ type: 'text', text: '补齐缺失的命令' }] }],
		tools: [], signal: controller.signal,
	})) events.push(e);
	expect(events.at(-1)).toMatchObject({ type: 'finish', requestId: 'receipt' });
	expect(fetch).toHaveBeenCalledTimes(2);
	const [first, retry] = (fetch as jest.Mock).mock.calls;
	expect(retry[0]).toBe(first[0]);
	expect(retry[1].body).toBe(first[1].body);
	expect(retry[1].signal).toBe(controller.signal);
	expect(first[1].headers['X-Rinspace-CSRF']).toBe('first-proof');
	expect(retry[1].headers['X-Rinspace-CSRF']).toBe('next-proof');
	expect(delivery.mock.calls.map(([event]) => event.type)).toEqual(['prepare', 'dispatch', 'confirmed']);
});

test.each([
	['different user', { id: 'other' }, {}],
	['different login', {}, { sid: 'session-2' }],
	['different epoch', { sessionEpoch: 2 }, {}],
	['identity change', { identityVersion: 2 }, {}],
	['unchanged login version', {}, { version: 1 }],
	['older login version', {}, { version: 0 }],
] as const)('does not resend a document on %s', async (_name, user, session) => {
	const login = rotatedLogin();
	expireBeforeDispatch(async () => ({
		...login, user: { ...login.user, ...user }, currentSession: { ...login.currentSession, ...session },
	}));
	await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow('登录状态已失效');
	expect(fetch).toHaveBeenCalledTimes(1);
});

test('does not loop on a second rejection, or forward text after a failed restoration', async () => {
	expireBeforeDispatch(async () => rotatedLogin());
	(fetch as jest.Mock).mockResolvedValueOnce(response('{}', 401));
	await expect(collect(new RinspaceAgentModel('run-1'))).rejects.toThrow('登录状态已失效');
	expect(fetch).toHaveBeenCalledTimes(2);
	expireBeforeDispatch(async () => { throw new Error('signed out'); });
	await expect(collect(new RinspaceAgentModel('run-2'))).rejects.toThrow('登录状态已失效');
	expect(fetch).toHaveBeenCalledTimes(3);
});

test('cancelling during login restoration does not replay the rejected turn', async () => {
	const controller = new AbortController();
	expireBeforeDispatch(async () => { controller.abort(); return rotatedLogin(); });
	await expect(collect(new RinspaceAgentModel('run-1'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
	expect(fetch).toHaveBeenCalledTimes(1);
});

function searches(id: string, queries: string[], offset = 0, line = 10): AgentMessage[] {
	return [
		{ id, role: 'assistant', createdAt: 1, content: queries.map(query => ({
			type: 'tool-call', toolCallId: id + query, toolName: 'search_project', input: { query, offset, maxResults: 100 },
		})) },
		{ id: id + '-output', role: 'tool', createdAt: 2, content: queries.map(query => ({
			type: 'tool-result', toolCallId: id + query, toolName: 'search_project', output: { query, matches: [{ path: 'moments.tex', line }] },
		})) },
	];
}

test('matches complete single and parallel search cycles only when evidence is unchanged', () => {
	const pair = ['\\Expect', '\\Prob'];
	const first = searches('a', pair);
	const again = searches('b', pair.slice().reverse());
	expect(repeatedSearch([...first, ...again])).toBe(true);
	expect(repeatedSearch([...first, ...again.slice(0, 1)])).toBe(false);
	expect(repeatedSearch([...first, ...searches('b', pair, 100)])).toBe(false);
	expect(repeatedSearch([...first, ...searches('b', pair, 0, 24)])).toBe(false);
	expect(repeatedSearch([...first, { role: 'user', id: 'u', createdAt: 3, content: [{ type: 'text', text: '再查一次' }] }, ...again])).toBe(false);
	const cycle = [...pair, '\\Cov', '\\indep'].flatMap((q, i) => searches(String(i), [q]));
	expect(repeatedSearch(cycle)).toBe(false);
	expect(repeatedSearch([...cycle, ...cycle])).toBe(true);
	again[1].content.push({ type: 'tool-result', toolName: 'read_project_files', toolCallId: 'r', output: {} });
	expect(repeatedSearch([...first, ...again])).toBe(false);
	const failed = searches('c', pair);
	Object.assign(failed[1].content[0], { isError: true });
	expect(repeatedSearch([...first, ...failed])).toBe(false);
});

test.each([['edit', true], ['ask', true], ['edit', false]] as const)(
	'only narrows search for the next supported editing dispatch (%s, scopes %s)', async (mode, enabled) => {
		(fetch as jest.Mock).mockResolvedValue(response(JSON.stringify({
			text: '继续', finishReason: 'stop', requestId: 'r2',
			usage: { inputTokens: 8, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
		})));
		const model = new RinspaceAgentModel('run', () => mode, undefined, undefined, undefined,
			undefined, undefined, undefined, undefined, 'actor-1', enabled);
		const messages = ['\\Expect', '\\Prob', '\\Expect', '\\Prob'].flatMap((q, i) => searches(String(i), [q]));
		const tools = ['read_project_files', 'search_project', 'apply_project_patch'].map(name => ({
			name, description: name, inputSchema: { type: 'object' },
		}));
		for await (const _ of model.stream({ messages, tools })) { /* consume */ }
		const req = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
		expect(req.tools).toEqual(tools);
		expect(req.messages).toHaveLength(messages.length);
		expect(req.toolScope).toEqual(enabled && mode === 'edit' ? ['read_project_files', 'apply_project_patch'] : undefined);
		messages.push({ id: 'r', role: 'tool', createdAt: 3, content: [
			{ type: 'tool-result', toolName: 'read_project_files', toolCallId: 'read', output: {} },
		] });
		for await (const _ of model.stream({ messages, tools })) { /* consume */ }
		expect(JSON.parse((fetch as jest.Mock).mock.calls[1][1].body).toolScope).toBeUndefined();
	},
);
