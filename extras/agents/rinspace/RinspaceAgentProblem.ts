// SPDX-License-Identifier: AGPL-3.0-or-later

type AgentOperation = 'config' | 'create' | 'recover' | 'turn' | 'abort';

const BODY_LIMIT = 4096;

const messages: Partial<Record<string, string>> = {
	UNAUTHENTICATED: '登录状态已失效，请重新登录。',
	PERMISSION_DENIED: '当前账号没有执行此操作的权限。',
	INSUFFICIENT_BALANCE: '善功余额不足，暂时无法继续。',
	DAILY_LIMIT: '今日琳的使用额度已用完，请明天再试。',
	TASK_BUDGET_LIMIT: '本次任务的善功预算已用完，请开始新任务。',
	CONTEXT_LIMIT: '本次任务的上下文已满，请新建任务继续。',
	SEARCH_REPEATED: '连续三轮搜索结果相同，琳已暂停。请指定文件或换个关键词。',
	POLICY_LIMIT: '本次任务已达到使用上限，请检查琳的使用策略。',
	SERVICE_PAUSED: '琳暂时关闭，请稍后再试。',
	DEPENDENCY_UNAVAILABLE: '琳暂时不可用，请稍后再试。',
	IDEMPOTENCY_CONFLICT: '任务状态已变化，请刷新后重试。',
};

async function publicProblemCode(response: Response): Promise<string> {
	const declared = Number(response.headers?.get?.('content-length') ?? '0');
	if (Number.isFinite(declared) && declared > BODY_LIMIT) return '';
	let raw: string;
	try {
		raw = await response.text();
	} catch {
		return '';
	}
	if (new TextEncoder().encode(raw).byteLength > BODY_LIMIT) return '';
	try {
		const value = JSON.parse(raw) as { code?: unknown };
		return typeof value.code === 'string' && /^[A-Z_]{2,64}$/.test(value.code)
			? value.code
			: '';
	} catch {
		return '';
	}
}

export async function rinspaceAgentProblem(
	response: Response,
	operation: AgentOperation,
): Promise<Error> {
	const code = await publicProblemCode(response);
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
