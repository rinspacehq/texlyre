// SPDX-License-Identifier: AGPL-3.0-or-later

type AgentOperation = 'config' | 'create' | 'recover' | 'turn' | 'abort';

export class TemporaryRateLimit extends Error {
	constructor(readonly delayMs: number) { super('请求过于频繁，稍后自动重试。'); }
}

const BODY_LIMIT = 4096;

const messages: Partial<Record<string, string>> = {
	UNAUTHENTICATED: '登录状态已失效，请重新登录。',
	PERMISSION_DENIED: '当前账号没有执行此操作的权限。',
	INSUFFICIENT_BALANCE: '善功余额不足，暂时无法继续。',
	DAILY_LIMIT: '今日琳的使用额度已用完，请明天再试。',
	TASK_BUDGET_LIMIT: '本次任务的善功预算已用完，请开始新任务。',
	CONTEXT_LIMIT: '本次任务的上下文已满，请新建任务继续。',
	SEARCH_REPEATED: '服务端未接受重复搜索，可继续当前任务。',
	POLICY_LIMIT: '本次任务已达到使用上限，请检查琳的使用策略。',
	SERVICE_PAUSED: '琳暂时关闭，请稍后再试。',
	DEPENDENCY_UNAVAILABLE: '琳暂时不可用，请稍后再试。',
	IDEMPOTENCY_CONFLICT: '任务状态已变化，请刷新后重试。',
};

// A validated error frame is a server response. Throwing TypeError here
// would classify it as a truncated body and replay a closed operation.
export function reportedTurnFailure(code: string): Error {
	return new Error(Object.hasOwn(messages, code) ? messages[code] : messages.DEPENDENCY_UNAVAILABLE);
}

async function publicProblemCode(response: Response): Promise<{ code: string; shortfall?: number }> {
	const declared = Number(response.headers?.get?.('content-length') ?? '0');
	if (Number.isFinite(declared) && declared > BODY_LIMIT) return { code: '' };
	let raw: string;
	try {
		raw = await response.text();
	} catch {
		return { code: '' };
	}
	if (new TextEncoder().encode(raw).byteLength > BODY_LIMIT) return { code: '' };
	try {
		const value = JSON.parse(raw) as { code?: unknown; shortfall?: unknown };
		return typeof value.code === 'string' && /^[A-Z_]{2,64}$/.test(value.code)
			? { code: value.code, shortfall: Number.isSafeInteger(value.shortfall) && Number(value.shortfall) > 0 && Number(value.shortfall) <= 1e12 ? Number(value.shortfall) : undefined }
			: { code: '' };
	} catch {
		return { code: '' };
	}
}

export async function rinspaceAgentProblem(
	response: Response,
	operation: AgentOperation,
): Promise<Error> {
	const { code, shortfall } = await publicProblemCode(response);
	if (shortfall && (code === 'INSUFFICIENT_BALANCE' || code === 'TASK_BUDGET_LIMIT'))
		return new Error((code === 'INSUFFICIENT_BALANCE' ? '钱包余额' : '本次任务预算') + '还差 ' + shortfall + ' 善功。');
	if (code === 'UNAUTHENTICATED' || response.status === 401) {
		return new Error(messages.UNAUTHENTICATED);
	}
	if (code === 'PERMISSION_DENIED' || response.status === 403) {
		return new Error(messages.PERMISSION_DENIED);
	}
	if (
		operation === 'create' &&
		(code === 'NOT_FOUND' || response.status === 404)
	) {
		return new Error('项目版本已变化，请同步仓库后重试。');
	}
	if (
		operation === 'recover' &&
		(code === 'NOT_FOUND' || response.status === 404)
	) {
		return new Error('上一项任务已失效，请开始新任务。');
	}
	if (operation === 'turn' && response.status === 429 && (!code || code === 'RATE_LIMITED' || code === 'TEMPORARILY_BUSY')) {
		const retry = response.headers?.get?.('Retry-After');
		if (retry && /^\d+$/.test(retry) && Number(retry) <= 30)
			return new TemporaryRateLimit(Number(retry) * 1000);
	}
	const message = messages[code];
	if (message) return new Error(message);
	if (operation === 'turn' && response.status >= 500 && response.status <= 599) {
		return new Error(messages.DEPENDENCY_UNAVAILABLE);
	}
	const labels: Record<AgentOperation, string> = {
		config: '琳配置加载失败',
		create: '琳任务创建失败',
		recover: '琳任务恢复失败',
		turn: '琳任务执行失败',
		abort: '琳任务停止失败',
	};
	return new Error(`${labels[operation]} (${response.status})`);
}
