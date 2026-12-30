// SPDX-License-Identifier: AGPL-3.0-or-later
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import RinspaceAgentPanel from '@extras/agents/rinspace/RinspaceAgentPanel';
import { clearAgentState } from '@extras/agents/rinspace/RinspaceAgentPersistence';
import type { HostContext } from '@src/workspace/contracts';

const mockCreate = jest.fn();
const mockLoadConfig = jest.fn();
const mockLoadRun = jest.fn();
const mockLoadState = jest.fn();
const mockRestore = jest.fn();

jest.mock('@rinspacehq/cline-embed/ui', () => ({
	AgentApprovalCard: () => <div data-testid='approval' />,
	AgentDiffFile: ({
		path,
		additions,
		deletions,
		children,
	}: {
		path: string;
		additions: number;
		deletions: number;
		children: ReactNode;
	}) => (
		<div data-testid='diff-file' data-path={path} data-additions={additions} data-deletions={deletions}>
			{children}
		</div>
	),
	AgentMessageList: ({
		empty,
		messages,
	}: {
		empty: ReactNode;
		messages: Array<{ id: string; content: ReactNode }>;
	}) => (
		<div data-testid='messages'>
			{messages.length === 0 ? empty : null}
			{messages.map((message) => <div key={message.id}>{message.content}</div>)}
		</div>
	),
	AgentToolView: ({
		label,
		status,
		children,
	}: {
		label: ReactNode;
		status: string;
		children: ReactNode;
	}) => <div data-testid='tool-card' data-status={status}>{label}{children}</div>,
}));

jest.mock('@src/components/common/Icons', () => ({
	ChatIcon: () => <span />,
	ChevronDownIcon: () => <span />,
	HistoryIcon: () => <span />,
	MoreHorizontalIcon: () => <span />,
	OptionsIcon: () => <span />,
	PlusIcon: () => <span />,
	StopIcon: () => <span />,
	ChevronUpIcon: () => <span />,
}));

jest.mock('@src/hooks/useCollab', () => ({
	useCollab: () => ({
		data: { documents: [], projectMetadata: { type: 'latex', mainFile: 'main.tex' } },
		changeData: jest.fn(),
	}),
}));

const mockCompiler = {
	isCompiling: false,
	compileError: null,
	logIndicator: 'idle',
	compileLog: '',
	compiledPdf: null,
	compiledCanvas: null,
	compiledOutput: null,
	compileDocument: jest.fn(),
};

jest.mock('@src/hooks/useLaTeX', () => ({ useLaTeX: () => mockCompiler }));
jest.mock('@src/hooks/useTypst', () => ({ useTypst: () => mockCompiler }));
jest.mock('@src/hooks/useExternalTypesetter', () => ({
	useExternalTypesetter: () => mockCompiler,
}));
jest.mock('@src/hooks/useSecrets', () => ({ useSecrets: () => ({}) }));
jest.mock('@src/hooks/useSettings', () => ({
	useSettings: () => ({ getSetting: jest.fn() }),
}));

jest.mock('@src/services/CollabService', () => ({
	collabService: { readDocumentContent: jest.fn() },
}));
jest.mock('@src/services/FileStoreService', () => ({
	fileStoreService: { getFileByPath: jest.fn() },
}));
jest.mock('@src/services/GitService', () => ({
	gitService: { commit: jest.fn() },
}));
jest.mock('@src/services/GitSyncService', () => ({
	gitSyncService: { preparePush: jest.fn(), push: jest.fn() },
}));
jest.mock('@src/services/TypesetterRegistryService', () => ({
	typesetterRegistryService: { get: jest.fn(), resolve: jest.fn() },
}));

jest.mock('@extras/agents/rinspace/RinspaceAgentPersistence', () => ({
	clearAgentState: jest.fn(),
	loadAgentState: (...args: unknown[]) => mockLoadState(...args),
	saveAgentState: jest.fn(),
	settledAgentMessages: (messages: unknown) => messages,
}));

jest.mock('@extras/agents/rinspace/RinspaceAgentRuntime', () => ({
	RinspaceAgentController: {
		create: (...args: unknown[]) => mockCreate(...args),
		restore: (...args: unknown[]) => mockRestore(...args),
	},
	isRinspaceAgentRunResumable: (status: string) =>
		status === 'ACTIVE' || status === 'RECOVERY_REQUIRED',
	reconcileRinspaceAgentMessages: (messages: unknown) => messages,
	loadRinspaceAgentConfig: (...args: unknown[]) => mockLoadConfig(...args),
	loadRinspaceAgentRun: (...args: unknown[]) => mockLoadRun(...args),
}));

jest.mock('@extras/agents/rinspace/RinspaceAgentTheme', () => ({
	rinspaceAgentTheme: {},
}));

const context: Extract<HostContext, { mode: 'managed' }> = {
	mode: 'managed',
	identity: { actorId: 'actor-1', permissionEpoch: 'epoch-1' },
	binding: {
		repositoryId: 'repo-1',
		branchBindingId: 'branch-1',
		ref: 'refs/heads/main',
		workspaceId: 'workspace-1',
		generation: 1,
		baseCommit: 'a'.repeat(40),
		objectFormat: 'sha1',
	},
	capabilities: ['read-source', 'write-source'],
};

beforeEach(() => {
	jest.clearAllMocks();
	mockLoadState.mockReturnValue(null);
	mockLoadRun.mockResolvedValue({ billing: null });
	mockLoadConfig.mockResolvedValue({
		enabled: true,
		model: 'deepseek-test',
		maxIterations: 8,
		maxOutputTokens: 4096,
		maxGoodness: 100,
	});
});

test('omits billing placeholders and technical usage copy before a task has started', async () => {
	render(<RinspaceAgentPanel context={context} projectId='project-1' />);
	await waitFor(() => expect(mockLoadConfig).toHaveBeenCalled());
	expect(screen.queryByText('实际扣费待确认')).toBeNull();
	expect(screen.queryByText('0 输入 token')).toBeNull();
	expect(screen.queryByText('0 输出 token')).toBeNull();
	expect(screen.queryByText(/善功上限/)).toBeNull();
	expect(screen.queryByText('描述你希望琳完成的写作任务。')).toBeNull();
});

test('reports header collapse to the host shell', async () => {
	const onCollapsedChange = jest.fn();
	render(
		<RinspaceAgentPanel
			context={context}
			projectId='project-1'
			collapsed={false}
			onCollapsedChange={onCollapsedChange}
			/>,
	);
	await waitFor(() => expect(mockLoadConfig).toHaveBeenCalled());
	fireEvent.click(screen.getByRole('button', { name: '折叠琳' }));
	expect(onCollapsedChange).toHaveBeenCalledWith(true);
});

test('single-flights run creation and rejects a controller returned after Stop', async () => {
	let resolveCreate: ((controller: unknown) => void) | undefined;
	mockCreate.mockImplementation(
		() => new Promise((resolve) => {
			resolveCreate = resolve;
		}),
	);
	const lateController = {
		runId: 'run-late',
		run: jest.fn(),
		abort: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	render(
		<RinspaceAgentPanel context={context} projectId='project-1' />,
	);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '继续修改' } });
	const send = screen.getByRole('button', { name: '发送' });
	fireEvent.click(send);
	fireEvent.click(send);

	expect(mockCreate).toHaveBeenCalledTimes(1);
	expect(composer).toHaveValue('');
	expect(composer).toHaveFocus();
	expect(screen.getByTestId('messages')).toHaveTextContent('继续修改');
	expect(screen.getByRole('button', { name: '新任务' })).toBeDisabled();
	fireEvent.change(composer, { target: { value: '下一条草稿\n保留第二行' } });
	fireEvent.keyDown(composer, { key: 'Enter', keyCode: 13 });
	expect(mockCreate).toHaveBeenCalledTimes(1);
	const signal = mockCreate.mock.calls[0]?.[5] as AbortSignal;
	expect(signal.aborted).toBe(false);
	const stop = screen.getByRole('button', { name: '停止' });
	expect(stop.closest('.rinspace-agent-composer')).not.toBeNull();
	fireEvent.click(stop);
	expect(signal.aborted).toBe(true);
	expect(composer).toHaveValue('下一条草稿\n保留第二行');

	await act(async () => {
		resolveCreate?.(lateController);
		await Promise.resolve();
	});
	expect(lateController.abort).toHaveBeenCalledTimes(1);
	expect(lateController.run).not.toHaveBeenCalled();
	expect(composer).toHaveValue('下一条草稿\n保留第二行');
});

test('aborts pending run creation when the ownership-scoped panel unmounts', async () => {
	let resolveCreate: ((controller: unknown) => void) | undefined;
	mockCreate.mockImplementation(
		() => new Promise((resolve) => {
			resolveCreate = resolve;
		}),
	);
	const lateController = {
		runId: 'run-after-unmount',
		run: jest.fn(),
		abort: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	const { unmount } = render(
		<RinspaceAgentPanel context={context} projectId='project-1' />,
	);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '继续修改' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	const signal = mockCreate.mock.calls[0]?.[5] as AbortSignal;

	unmount();
	expect(signal.aborted).toBe(true);
	await act(async () => {
		resolveCreate?.(lateController);
		await Promise.resolve();
	});
	expect(lateController.abort).toHaveBeenCalledTimes(1);
	expect(lateController.run).not.toHaveBeenCalled();
});

test('detaches on page unload without aborting the durable run', async () => {
	const controller = {
		runId: 'run-refresh',
		run: jest.fn(async () => undefined),
		abort: jest.fn(),
		detach: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	mockCreate.mockResolvedValue(controller);
	const { unmount } = render(
		<RinspaceAgentPanel context={context} projectId='project-1' />,
	);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '刷新后继续' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await waitFor(() => expect(controller.run).toHaveBeenCalled());

	fireEvent(window, new Event('pagehide'));
	unmount();

	expect(controller.detach).toHaveBeenCalledTimes(1);
	expect(controller.abort).not.toHaveBeenCalled();
});

test('aborts a durable run on an ordinary ownership teardown', async () => {
	const controller = {
		runId: 'run-switch',
		run: jest.fn(async () => undefined),
		abort: jest.fn(),
		detach: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	mockCreate.mockResolvedValue(controller);
	const { unmount } = render(
		<RinspaceAgentPanel context={context} projectId='project-1' />,
	);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '切换前任务' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await waitFor(() => expect(controller.run).toHaveBeenCalled());

	unmount();

	expect(controller.abort).toHaveBeenCalledTimes(1);
	expect(controller.detach).not.toHaveBeenCalled();
});

test('retains a terminal run for bill recovery without restoring it as writable', async () => {
	mockLoadState.mockReturnValue({
		version: 1,
		runId: 'run-finished',
		messages: [],
		usage: {
			inputTokens: 1,
			outputTokens: 1,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
		savedAt: 1,
	});
	mockLoadRun.mockResolvedValue({
		id: 'run-finished',
		projectId: 'project-1',
		status: 'ABORTED',
		confirmedTurns: [],
		billing: {
			model: 'model-1', providerPriceVersion: 'price-1', currency: 'CNY', pendingTurns: 0,
			providerCostCnyMicros: '20', goodnessChargedSg: '1', goodnessRevenueCnyMicros: '500', profitCnyMicros: '480',
			turns: [{ iteration: 1, operationId: 'operation-1', requestId: 'receipt-1', receiptSha256: 'a'.repeat(64),
				inputTokens: 7, cachedInputTokens: 2, outputTokens: 3,
				providerCostCnyMicros: '20', goodnessChargedSg: '1', goodnessRevenueCnyMicros: '500', profitCnyMicros: '480' }],
		},
		usage: {
			inputTokens: 1,
			outputTokens: 1,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
	});

	render(<RinspaceAgentPanel context={context} projectId='project-1' />);

	await waitFor(() => expect(screen.getByText('上一项琳任务已结束，请开始新任务')).toBeInTheDocument());
	expect(clearAgentState).not.toHaveBeenCalled();
	expect(screen.getByText('已结算 1 善功 · 1 回合')).toBeInTheDocument();
	expect(screen.getByText('回执 receipt-1')).toBeInTheDocument();
	expect(mockRestore).not.toHaveBeenCalled();
	expect(screen.getByText('上一项琳任务已结束，请开始新任务')).toBeInTheDocument();
});

test('single-flights recovery across repeated renders', async () => {
	mockLoadState.mockReturnValue({
		version: 1,
		runId: 'run-recovering',
		messages: [],
		usage: {
			inputTokens: 1,
			outputTokens: 1,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
		},
		savedAt: 1,
	});
	let resolveRun: ((run: unknown) => void) | undefined;
	mockLoadRun.mockImplementation(
		() => new Promise((resolve) => {
			resolveRun = resolve;
		}),
	);
	const restored = {
		runId: 'run-recovering',
		run: jest.fn(),
		abort: jest.fn(),
		detach: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	mockRestore.mockReturnValue(restored);
	const { rerender } = render(
		<RinspaceAgentPanel context={context} projectId='project-1' />,
	);
	await waitFor(() => expect(mockLoadRun).toHaveBeenCalledTimes(1));

	rerender(<RinspaceAgentPanel context={{ ...context }} projectId='project-1' />);
	rerender(<RinspaceAgentPanel context={{ ...context }} projectId='project-1' />);
	expect(mockLoadRun).toHaveBeenCalledTimes(1);

	await act(async () => {
		resolveRun?.({
			id: 'run-recovering',
			projectId: 'project-1',
			status: 'ACTIVE',
			confirmedTurns: [],
			usage: {
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		});
		await Promise.resolve();
	});
	expect(mockRestore).toHaveBeenCalledTimes(1);
});

test('does not submit Enter while an input method composition is active', async () => {
	const controller = {
		runId: 'run-ime',
		run: jest.fn(async () => undefined),
		abort: jest.fn(),
		subscribe: jest.fn(() => jest.fn()),
	};
	mockCreate.mockResolvedValue(controller);
	render(<RinspaceAgentPanel context={context} projectId='project-1' />);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '输入中文' } });
	fireEvent.compositionStart(composer);
	fireEvent.keyDown(composer, { key: 'Enter', keyCode: 229, isComposing: true });
	expect(mockCreate).not.toHaveBeenCalled();
	expect(composer).toHaveValue('输入中文');

	fireEvent.compositionEnd(composer);
	fireEvent.keyDown(composer, { key: 'Enter', keyCode: 13 });
	await waitFor(() => expect(controller.run).toHaveBeenCalledWith('输入中文'));
	expect(mockCreate).toHaveBeenCalledTimes(1);
});

test('renders Cline tool cards and bounded project diff cards', async () => {
	let listener: ((view: unknown) => void) | undefined;
	const controller = {
		runId: 'run-cards',
		run: jest.fn(async () => undefined),
		abort: jest.fn(),
		subscribe: jest.fn((next: (view: unknown) => void) => {
			listener = next;
			return jest.fn();
		}),
	};
	mockCreate.mockResolvedValue(controller);
	render(<RinspaceAgentPanel context={context} projectId='project-1' />);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	expect(composer.closest('.rinspace-agent')).toHaveClass('rinspace-cline-embed');
	fireEvent.change(composer, { target: { value: '检查修改' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await waitFor(() => expect(controller.subscribe).toHaveBeenCalled());

	act(() => {
		listener?.({
			pendingApproval: null,
			snapshot: {
				agentId: 'agent-1',
				status: 'completed',
				iteration: 1,
				pendingToolCalls: [],
				usage: {
					inputTokens: 8,
					outputTokens: 5,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				},
				messages: [
					{
						id: 'assistant-call',
						role: 'assistant',
						createdAt: 1,
						content: [{
							type: 'tool-call',
							toolCallId: 'call-1',
							toolName: 'git_status',
							input: { includeComparisons: true },
						}],
					},
					{
						id: 'tool-result',
						role: 'tool',
						createdAt: 2,
						content: [{
							type: 'tool-result',
							toolCallId: 'call-1',
							toolName: 'git_status',
							output: {
								ok: true,
								comparisons: [{
									path: 'main.tex',
									before: '旧标题\n正文',
									after: '新标题\n正文',
								}],
							},
						}],
					},
				],
			},
		});
	});

	expect(screen.getAllByTestId('tool-card')).toHaveLength(1);
	expect(screen.getByText('检查 Git 状态完成')).toBeInTheDocument();
	const diff = screen.getByTestId('diff-file');
	expect(diff).toHaveAttribute('data-path', 'main.tex');
	expect(diff).toHaveAttribute('data-additions', '1');
	expect(diff).toHaveAttribute('data-deletions', '1');
	expect(diff).toHaveTextContent('旧标题');
	expect(diff).toHaveTextContent('新标题');
});

test.each([
	['Agent runtime exceeded maxIterations (24)', '已达到本任务的最大回合数，请检查结果后开始新任务。'],
])('shows the stopped runtime reason: %s', async (lastError, expected) => {
	let listener: ((view: unknown) => void) | undefined;
	const controller = {
		runId: 'run-failed', run: jest.fn(async () => undefined), abort: jest.fn(),
		subscribe: jest.fn((next: (view: unknown) => void) => { listener = next; return jest.fn(); }),
	};
	mockCreate.mockResolvedValue(controller);
	render(<RinspaceAgentPanel context={context} projectId='project-1' />);
	const composer = screen.getByPlaceholderText('让琳阅读、修改、编译或提交当前项目…');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '修改项目' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await waitFor(() => expect(controller.subscribe).toHaveBeenCalled());
	act(() => listener?.({ pendingApproval: null, snapshot: {
		agentId: 'agent-1', status: 'failed', iteration: 24, pendingToolCalls: [], messages: [], lastError,
		usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
	} }));
	expect(await screen.findByText(expected)).toHaveAttribute('data-tone', 'error');
});

test('preserves unsent text across refresh, isolates projects, and does not submit on restore', async () => {
	sessionStorage.clear();
	const first = render(<RinspaceAgentPanel context={context} projectId='one' />);
	const composer = () => screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(composer()).toBeEnabled());
	fireEvent.change(composer(), { target: { value: '下一章先补引理' } });
	fireEvent.change(screen.getByLabelText('琳的工作方式'), { target: { value: 'ask' } });
	first.unmount();
	const second = render(<RinspaceAgentPanel context={context} projectId='one' />);
	expect(composer()).toHaveValue('下一章先补引理');
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('ask');
	second.rerender(<RinspaceAgentPanel context={context} projectId='two' />);
	expect(composer()).toHaveValue('');
	second.rerender(<RinspaceAgentPanel context={{...context,identity:{...context.identity,actorId:'another'}}} projectId='one' />);
	expect(composer()).toHaveValue('');
	expect(mockCreate).not.toHaveBeenCalled();
	second.unmount();
	sessionStorage.clear();
});

test('includes a real selection in the first question and never executes it on selection alone', async () => {
	sessionStorage.clear();
	const { fileStoreService } = await import('@src/services/FileStoreService');
	const { hostFileEditorService } = await import('@src/services/HostFileEditorService');
	Object.assign(fileStoreService, {
		getCurrentProjectId: () => 'project-1',
		getFile: async () => ({ path: '/chapters/A.md', type: 'file' }),
		getAllFiles: async () => [{ id: 'one', path: '/chapters/A.md', type: 'file' }],
	});
	const unregister = hostFileEditorService.registerAdapter('project-1', 'one', {
		read: () => '全部正文',
		selection: () => ({ text: '选中的 $x^2$', location: '第 2 段' }),
		apply: () => { throw new Error('unexpected edit'); },
	});
	const controller = { runId: 'reference-run', run: jest.fn(), abort: jest.fn(), subscribe: () => () => {} };
	mockCreate.mockResolvedValue(controller);
	const panel = render(<RinspaceAgentPanel context={context} projectId='project-1' />);
	await screen.findByText('chapters/A.md · 第 2 段');
	expect(mockCreate).not.toHaveBeenCalled();
	fireEvent.click(screen.getByText('固定'));
	unregister();
	fireEvent.change(screen.getByLabelText('琳的工作方式'), { target: { value: 'ask' } });
	fireEvent.change(screen.getByLabelText('给琳的消息'), { target: { value: '这一步呢？' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await waitFor(() => expect(controller.run).toHaveBeenCalledWith(expect.stringContaining('选中的 $x^2$'), 'ask'));
	expect(controller.run.mock.calls[0][0]).not.toContain('全部正文');
	panel.unmount();
	sessionStorage.clear();
});

test('a slow file lookup cannot attach an earlier selection after switching chapters', async () => {
	sessionStorage.clear();
	const { fileStoreService } = await import('@src/services/FileStoreService');
	const { hostFileEditorService: host } = await import('@src/services/HostFileEditorService');
	let finish!: (data: unknown) => void;
	const first = new Promise(resolve => { finish = resolve; });
	Object.assign(fileStoreService, {
		getCurrentProjectId: () => 'book',
		getFile: (id: string) => id === 'first' ? first : Promise.resolve({ path: '/B.tex', type: 'file' }),
	});
	const register = (id: string) => host.registerAdapter('book', id, {
		read: () => id, selection: () => ({ text: id, location: '1:1–1:4' }),
		apply: () => { throw new Error('unexpected edit'); },
	});
	const cleanupFirst = register('first');
	const panel = render(<RinspaceAgentPanel context={context} projectId='book' />);
	let cleanupSecond!: () => void;
	act(() => { cleanupSecond = register('second'); });
	await screen.findByText('B.tex · 1:1–1:4');
	await act(async () => { finish({ path: '/A.tex', type: 'file' }); await first; });
	expect(screen.queryByText(/A\.tex/)).toBeNull();
	expect(screen.getByText('B.tex · 1:1–1:4')).toBeVisible();
	fireEvent.click(screen.getByLabelText('移除选区'));
	expect(screen.queryByText(/B\.tex/)).toBeNull();
	panel.unmount();
	cleanupFirst();
	cleanupSecond();
	sessionStorage.clear();
});

test('park failed instructions independently and recover the original mode and references only on request', async () => {
	sessionStorage.clear();
	const { withReferences } = await import('@extras/agents/rinspace/RinspaceAgentDraft');
	const refs = [{ path: 'A.tex', location: '2:1–2:6', text: '公式 $a$' }];
	const controller = {
		runId: 'fail-and-restore', run: jest.fn().mockRejectedValue(new Error('模拟失败')),
		subscribe: () => () => {}, abort: jest.fn(),
		parkUnsent: () => mockCreate.mock.calls[0][3].outbox.save([
			{ id: 'first', runId: 'fail-and-restore', mode: 'ask', kind: 'steer', input: withReferences('只看证明', refs) },
			{ id: 'last', runId: 'fail-and-restore', mode: 'ask', kind: 'queue', input: withReferences('最后再检查', refs) },
		]),
	};
	mockCreate.mockResolvedValue(controller);
	const panel = render(<RinspaceAgentPanel context={context} projectId='book' />);
	const composer = screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(composer).toBeEnabled());
	fireEvent.change(composer, { target: { value: '请检查' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	await screen.findByText(/未发送 · 提问 · 只看证明/);
	expect(composer).toHaveValue('');
	expect(screen.getAllByRole('button', { name: '取回草稿' })).toHaveLength(2);
	fireEvent.click(screen.getAllByRole('button', { name: '取回草稿' })[0]);
	expect(composer).toHaveValue('只看证明');
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('ask');
	expect(screen.getByText(/未发送 · 提问 · 最后再检查/)).toBeInTheDocument();
	expect(screen.getAllByText('A.tex · 2:1–2:6')).toHaveLength(1);
	fireEvent.change(screen.getByLabelText('琳的工作方式'), { target: { value: 'edit' } });
	expect(controller.run).toHaveBeenCalledTimes(1);
	panel.unmount();
	sessionStorage.clear();
});

test('fork from a selected line into a separately billed read-only run and return to an untouched draft', async () => {
	sessionStorage.clear();
	const { remember, recent } = await import('@extras/agents/rinspace/RinspaceAgentArchive');
	const scope = 'lin:' + JSON.stringify(['actor-1', 'book']);
	remember(scope, [{ id: 'main', time: 1, base: '123456789abcdef', state: '已完成', lines: [
		{ role: 'user', text: '检查第二章' }, { role: 'assistant', text: '原来的证明' },
		{ role: 'user', text: '不应继承' },
	] }]);
	const controller = { runId: 'aside', run: jest.fn(async () => undefined), subscribe: () => () => {}, abort: jest.fn() };
	mockCreate.mockResolvedValue(controller);
	const panel = render(<RinspaceAgentPanel context={context} projectId="book" />);
	const field = () => screen.getByLabelText('给琳的消息');
	const button = (name: string) => screen.getByRole('button', { name });
	await waitFor(() => expect(field()).toBeEnabled());
	fireEvent.change(field(), { target: { value: '主任务的草稿' } });
	fireEvent.click(button('历史'));
	fireEvent.click(screen.getByText('检查第二章'));
	fireEvent.click(screen.getAllByRole('button', { name: '从这里旁问' })[1]);
	await waitFor(() => expect(field()).toBeEnabled());
	expect(screen.getByLabelText('琳的工作方式')).toBeDisabled();
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('ask');
	expect(field()).toHaveValue('');
	fireEvent.change(field(), { target: { value: '这里是什么意思' } });
	fireEvent.click(button('发送'));
	await waitFor(() => expect(controller.run).toHaveBeenCalledWith(expect.stringContaining('原来的证明'), 'ask'));
	expect(controller.run.mock.calls[0]).not.toEqual(expect.arrayContaining([expect.stringContaining('不应继承')]));
	expect(mockCreate.mock.calls[0][4]).toEqual([]);
	await waitFor(() => expect(button('返回主任务')).toBeEnabled());
	fireEvent.click(button('返回主任务'));
	expect(field()).toHaveValue('主任务的草稿');
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('edit');
	expect(recent(scope)[0].lines).toHaveLength(3);
	expect(recent(scope + 'other')).toHaveLength(0);
	panel.unmount();
	sessionStorage.clear();
});

test('commands fill a draft without auto-submitting or erasing a prior requirement', async () => {
	sessionStorage.clear();
	render(<RinspaceAgentPanel context={context} projectId="commands" invocation={{ command: 'actions' }} />);
	const field = screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(field).toBeEnabled());
	fireEvent.change(field, { target: { value: '保留公式' } });
	fireEvent.change(screen.getByLabelText('搜索操作和设置'), { target: { value: '引用' } });
	fireEvent.click(screen.getByRole('button', { name: /核对引用/ }));
	expect((field as HTMLTextAreaElement).value).toContain('保留公式');
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('ask');
	fireEvent.change(field, { target: { value: '/plan' } });
	fireEvent.compositionStart(field);
	fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
	expect(field).toHaveValue('/plan');
	fireEvent.compositionEnd(field);
	fireEvent.keyDown(field, { key: 'Enter' });
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('plan');
	expect(mockCreate).not.toHaveBeenCalled();
});

test.each(['button', 'enter'])('routes /plan plus a request to read-only planning via %s', async submit => {
	sessionStorage.clear();
	const controller = {
		runId: 'run-plan', run: jest.fn(async () => undefined),
		abort: jest.fn(), subscribe: jest.fn(() => jest.fn()),
	};
	mockCreate.mockResolvedValue(controller);
	render(<RinspaceAgentPanel context={context} projectId={'plan-' + submit} />);
	const field = screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(field).toBeEnabled());
	const picker = screen.getByLabelText('琳的工作方式') as HTMLSelectElement;
	expect(Array.from(picker.options, item => item.value)).toEqual(['edit', 'ask']);
	fireEvent.change(field, { target: { value: '  /plan  检查第三章\n保留符号' } });
	if (submit === 'button') fireEvent.click(screen.getByRole('button', { name: '发送' }));
	else fireEvent.keyDown(field, { key: 'Enter', keyCode: 13 });
	await waitFor(() => expect(controller.run).toHaveBeenCalledWith('检查第三章\n保留符号', 'plan'));
	expect(controller.run).toHaveBeenCalledTimes(1);
	expect(picker).toHaveValue('plan');
});

test('the bare /plan button opens a draft and restores its read-only scope after refresh', async () => {
	sessionStorage.clear();
	const first = render(<RinspaceAgentPanel context={context} projectId="bare-plan" />);
	const field = screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(field).toBeEnabled());
	fireEvent.change(field, { target: { value: '/plan' } });
	fireEvent.click(screen.getByRole('button', { name: '发送' }));
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('plan');
	const draft = (field as HTMLTextAreaElement).value;
	expect(draft).toContain('计划');
	first.unmount();
	render(<RinspaceAgentPanel context={context} projectId="bare-plan" />);
	expect(screen.getByLabelText('给琳的消息')).toHaveValue(draft);
	expect(screen.getByLabelText('琳的工作方式')).toHaveValue('plan');
	expect(mockCreate).not.toHaveBeenCalled();
});

test('reconnecting leaves the current draft unsent', async () => {
	const connected = mockLoadConfig.getMockImplementation()!;
	mockLoadConfig.mockRejectedValue(new Error('登录状态已失效'));
	render(<RinspaceAgentPanel context={context} projectId="reconnect" />);
	const reconnect = await screen.findByRole('button', { name: '重新连接' });
	const field = screen.getByLabelText('给琳的消息');
	fireEvent.change(field, { target: { value: '只修改第二章' } });
	mockLoadConfig.mockImplementation(connected);
	fireEvent.click(reconnect);
	await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled());
	expect(field).toHaveValue('只修改第二章');
	expect(mockCreate).not.toHaveBeenCalled();
});

test('keeps conversation controls in the title and actions below the draft when menus open', async () => {
	render(<RinspaceAgentPanel context={context} projectId="project-1" />);
	const field = screen.getByLabelText('给琳的消息');
	await waitFor(() => expect(field).toBeEnabled());
	const composer = field.closest('.rinspace-agent-composer')!;
	const controls = composer.querySelector('.lin-compose-tools')!;
	expect(field.nextElementSibling).toBe(controls);
	expect(controls.firstElementChild).toHaveAttribute('aria-label', '添加引用');
	expect(controls.lastElementChild).toContainElement(screen.getByRole('button', { name: '发送' }));
	expect(screen.getByRole('button', { name: '新任务' }).closest('.ui-panel-header')).toBeTruthy();
	const menu = screen.getByTitle('更多操作');
	expect(menu.closest('.ui-panel-header')).toBeTruthy();
	fireEvent.change(field, { target: { value: '未发送的指令' } });
	fireEvent.click(menu);
	expect(menu.parentElement).toHaveAttribute('open');
	fireEvent.keyDown(menu, { key: 'Escape' });
	expect(menu.parentElement).not.toHaveAttribute('open');
	fireEvent.click(controls.firstElementChild!);
	const search = screen.getByLabelText('搜索项目文件');
	fireEvent.keyDown(search, { key: 'Escape' });
	expect(screen.queryByLabelText('搜索项目文件')).not.toBeInTheDocument();
	expect(field).toHaveValue('未发送的指令');
	expect(mockCreate).not.toHaveBeenCalled();
});
