// SPDX-License-Identifier: AGPL-3.0-or-later
// The trace accepts only enumerated phases and counters. It never receives
// source paths, message fragments, arguments, errors or operation identifiers.
export const phases = {
	queue: '排队', context: '准备上下文', authorize: '校验和预留', search: '检索', read: '读文件',
	build: '编译', change: '修改', git: '版本控制', dispatch: '等待响应', first: '首段',
	gateway: '网关往返', upstream: '模型请求', overhead: '网关其余耗时', sidecar: '模型服务往返',
	settlement: '回执和结算', recover: '查询回执', retry: '重试', response: '完整响应',
} as const;
type Phase = keyof typeof phases;
type Span = { phase: Phase; at: number; ms: number; bytes?: number };
export type ServerTiming = Partial<Record<'authorize' | 'sidecar' | 'gateway' | 'upstream' | 'settlement', number>>;

const valid = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 86400000;
const part = (name: string): Phase => {
	switch (name) {
		case 'search_project': return 'search';
		case 'compile_project': return 'build';
		case 'list_project_files': case 'read_compile_diagnostics': case 'read_project_files': return 'read';
		case 'git_status': case 'create_git_commit': case 'push_git_commits': return 'git';
		default: return 'change';
	}
};

export class AgentTrace {
	private readonly origin = Date.now();
	private spans: Span[] = [];
	private listeners = new Set<() => void>();
	private enabled = true;
	get active() { return this.enabled; }
	list = () => this.spans as readonly Span[];
	subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
	private replace(items: Span[]) {
		this.spans = items.slice(-256);
		for (const notify of this.listeners) notify();
	}
	clear() { this.replace([]); }
	setEnabled(value: boolean) { this.enabled = value; this.clear(); }

	record(phase: Phase, duration: number, bytes?: number) {
		const ms = Math.round(duration);
		if (!this.enabled || !Object.hasOwn(phases, phase) || !valid(ms)) return;
		const at = Math.max(0, Date.now() - this.origin - ms);
		this.replace([...this.spans, { phase, at, ms, ...(valid(bytes) ? { bytes } : {}) }]);
	}

	tool(name: string, ms: number) { this.record(part(name), ms); }
	timing = (value: unknown) => {
		if (!value || typeof value !== 'object') return;
		const t = value as ServerTiming;
		for (const field of ['authorize', 'sidecar', 'gateway', 'upstream', 'settlement'] as const) {
			const n = t[field];
			if (valid(n)) this.record(field, n);
		}
		if (valid(t.gateway) && valid(t.upstream)) this.record('overhead', t.gateway - t.upstream);
	};

	export(config: { model: string; capabilities?: { policyVersion: number } },
		bill?: { pendingTurns: number; turns: { inputTokens: number; cachedInputTokens: number; outputTokens: number; goodnessChargedSg: string }[] } | null) {
		const count = (n: number) => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
		return JSON.stringify({ schema: 1, model: 'managed',
			policy: count(config.capabilities?.policyVersion ?? -1), spans: this.spans,
			pending: bill ? count(bill.pendingTurns) : undefined,
			settled: bill?.turns.map(t => ({
				input: count(t.inputTokens), cached: count(t.cachedInputTokens), uncached: count(t.inputTokens - t.cachedInputTokens),
				output: count(t.outputTokens), charged: /^\d{1,13}$/.test(t.goodnessChargedSg) ? t.goodnessChargedSg : undefined,
			})),
		}, null, 2);
	}
}
