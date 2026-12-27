// SPDX-License-Identifier: AGPL-3.0-or-later
import { AgentTrace } from '@extras/agents/rinspace/RinspaceAgentTrace';
import { taskCeiling } from '@extras/agents/rinspace/RinspaceAgentBudgetModel';
import { rinspaceAgentProblem } from '@extras/agents/rinspace/RinspaceAgentProblem';

test('export includes aggregate timing, cost and usage but never raw diagnostics or identifiers', () => {
	const trace = new AgentTrace();
	const secret = '正文@@secret/user.tex';
	trace.record('queue', 2);
	trace.tool('compile_project', 120);
	trace.tool('search_project', 21);
	trace.tool(secret, 33);
	trace.record(secret as 'queue', 1);
	trace.timing({ gateway: 1500, upstream: 1430, account: secret, sidecar: secret, authorize: -1 });
	const config = { model: secret, token: secret, capabilities: { policyVersion: 7, key: secret } };
	const bill = { pendingTurns: 1, turns: [{ inputTokens: 10, cachedInputTokens: 3,
		outputTokens: 2, goodnessChargedSg: '4', requestId: secret, operationId: secret }] };
	const json = trace.export(config, bill);
	expect(json).not.toContain(secret);
	expect(JSON.parse(json)).toMatchObject({ model: 'managed', policy: 7, pending: 1,
		settled: [{ input: 10, cached: 3, uncached: 7, output: 2, charged: '4' }] });
	expect(trace.list().at(-1)).toMatchObject({ phase: 'overhead', ms: 70 });
	for (let i = 0; i < 300; i++) trace.record('context', i, i * 2);
	expect(trace.list()).toHaveLength(256);
	trace.setEnabled(false);
	trace.tool('compile_project', 900);
	expect(trace.list()).toHaveLength(0);
});

test('only accepts a voluntary lower integer cap when the server supports it', () => {
	const config = { model: 'deepseek-flash', maxGoodness: 16, maxIterations: 8, maxOutputTokens: 1024, enabled: true };
	expect(taskCeiling(config, '5')).toBe(16);
	const capabilities = { tools: true, vision: false, canLimit: true, input: 100, cached: 2,
		output: 400, scale: 10, policyVersion: 4, priceVersion: 'v4', contextBytes: 1000 };
	const cap = (v: string) => taskCeiling({ ...config, capabilities }, v);
	expect(cap('')).toBe(16);
	expect(cap('4')).toBe(4);
	for (const v of ['0', '-3', '1.2', '1e1', '17']) expect(cap(v)).toBeUndefined();
});

test('only an exact verified shortfall is exposed', async () => {
	const error = (v: unknown) => rinspaceAgentProblem({ status: 402, text: async () => JSON.stringify({
		code: 'INSUFFICIENT_BALANCE', shortfall: v, internal: '/secret' }) } as Response, 'turn');
	expect((await error(3)).message).toContain('差 3 善功');
	expect((await error('4')).message).not.toContain('4');
	expect((await error(-4)).message).not.toContain('4');
});


test('preferences preserve project and account boundaries and drop disabled or deleted facts on a fresh read', async () => {
	const { AgentPreferences } = await import('@extras/agents/rinspace/RinspaceAgentPreferencesModel');
	const book = new AgentPreferences('actor-a', 'one', 'scope-a');
	const other = new AgentPreferences('actor-a', 'two', 'scope-b');
	const different = new AgentPreferences('actor-b', 'one', 'scope-c');
	const note = (text: string) => ({ text, enabled: true });
	book.write('personal', note('语言=中文'));
	book.write('project', note('K=域'));
	other.write('project', note('K=紧集'));
	book.write('session', note('K=数域'));
	expect(different.references()).toEqual([]);
	expect(book.resolve().conflicts).toHaveLength(1);
	expect(other.references().map(r => r.text)).toEqual(['语言 = 中文', 'K = 紧集']);
	expect(book.references().map(r => r.text)).toEqual(['语言 = 中文', 'K = 数域']);
	book.write('session', note(''));
	book.write('personal', { text: '语言=中文', enabled: false });
	expect(new AgentPreferences('actor-a', 'one', 'scope-a').references()).toEqual([{ path: '作品术语', text: 'K = 域' }]);
	expect(other.references().map(r => r.text)).toEqual(['K = 紧集']);
});
