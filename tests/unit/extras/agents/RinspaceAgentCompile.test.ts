// SPDX-License-Identifier: AGPL-3.0-or-later
import {
	compileConfiguredProject,
	type RinspaceAgentCompileState,
} from '@extras/agents/rinspace/RinspaceAgentCompile';

function createState(): RinspaceAgentCompileState {
	return {
		diagnostics: [],
		metadata: {
			name: 'Agent test',
			description: '',
			type: 'latex',
			mainFile: 'main.tex',
		},
		revision: 1,
		busy: false,
		compileLatex: jest.fn(async () => undefined),
		compileTypst: jest.fn(async () => undefined),
		compileExternal: jest.fn(async () => undefined),
		compileMarkdown: jest.fn(async (mainFile) => ({
			compilerId: 'milkdown-preview',
			mainFile,
			status: 'success' as const,
			error: null,
			log: 'Markdown preview ready',
			outputBytes: 80,
		})),
		outputBytes: () => undefined,
	};
}

test('runs the managed LaTeX entry and returns only its newly published result', async () => {
	let state = createState();
	state.metadata = {
		name: 'Managed LaTeX',
		description: '',
		managedBuild: {
			authority: 'rinspace.yaml',
			status: 'valid',
			format: 'latex',
			entry: 'book/main.tex',
		},
	};
	state.compileLatex = jest.fn(async () => {
		state = {
			...state,
			revision: 2,
			diagnostics: [{
				id: 'latex',
				status: 'success',
				error: null,
				log: 'LaTeX succeeded',
			}],
			outputBytes: (source) => source === 'latex' ? 4096 : undefined,
		};
	});
	const resolveCompiler = jest.fn(() => ({ id: 'internal:latex' }));

	await expect(compileConfiguredProject({
		getState: () => state,
		resolveCompiler,
		wait: async () => undefined,
	})).resolves.toEqual({
		compilerId: 'internal:latex',
		mainFile: '/book/main.tex',
		status: 'success',
		error: null,
		log: 'LaTeX succeeded',
		outputBytes: 4096,
	});
	expect(state.compileLatex).toHaveBeenCalledWith('/book/main.tex');
	expect(resolveCompiler).toHaveBeenCalledWith('latex', undefined);
});

test('uses the selected legacy Typst compiler and reports its failure', async () => {
	let state = createState();
	state.metadata = {
		name: 'Typst',
		description: '',
		type: 'typst',
		mainFile: '/main.typ',
		compilerId: 'internal:typst',
	};
	state.compileTypst = jest.fn(async () => {
		state = {
			...state,
			revision: 2,
			diagnostics: [{
				id: 'typst',
				status: 'error',
				error: 'Typst failed',
				log: 'line 2: unknown variable',
			}],
		};
	});
	const resolveCompiler = jest.fn(() => ({ id: 'internal:typst' }));

	await expect(compileConfiguredProject({
		getState: () => state,
		resolveCompiler,
		wait: async () => undefined,
	})).resolves.toMatchObject({
		compilerId: 'internal:typst',
		mainFile: '/main.typ',
		status: 'error',
		error: 'Typst failed',
	});
	expect(state.compileTypst).toHaveBeenCalledWith('/main.typ');
	expect(resolveCompiler).toHaveBeenCalledWith('typst', 'internal:typst');
});

test('routes a managed Markdown project through the existing preview compiler', async () => {
	const state = createState();
	state.metadata = {
		name: 'Markdown',
		description: '',
		managedBuild: {
			authority: 'rinspace.yaml',
			status: 'valid',
			format: 'markdown',
			entry: 'README.md',
		},
	};
	const resolveCompiler = jest.fn();

	await expect(compileConfiguredProject({
		getState: () => state,
		resolveCompiler,
	})).resolves.toMatchObject({
		compilerId: 'milkdown-preview',
		mainFile: '/README.md',
		status: 'success',
	});
	expect(state.compileMarkdown).toHaveBeenCalledWith('/README.md');
	expect(resolveCompiler).not.toHaveBeenCalled();
});

test('fails closed instead of returning a stale final diagnostic', async () => {
	const state = createState();
	state.diagnostics = [{
		id: 'latex',
		status: 'success',
		error: null,
		log: 'Result from the previous compilation',
	}];

	await expect(compileConfiguredProject({
		getState: () => state,
		resolveCompiler: () => ({ id: 'internal:latex' }),
		wait: async () => undefined,
		maxPollAttempts: 2,
	})).rejects.toThrow('did not publish a final result');
});

test('rejects an already running compiler and an invalid managed build', async () => {
	const busy = createState();
	busy.busy = true;
	await expect(compileConfiguredProject({
		getState: () => busy,
		resolveCompiler: () => ({ id: 'internal:latex' }),
	})).rejects.toThrow('already running');

	const invalid = createState();
	invalid.metadata = {
		name: 'Invalid',
		description: '',
		managedBuild: {
			authority: 'rinspace.yaml',
			status: 'invalid',
			message: 'Invalid rinspace.yaml',
		},
	};
	await expect(compileConfiguredProject({
		getState: () => invalid,
		resolveCompiler: () => ({ id: 'internal:latex' }),
	})).rejects.toThrow('Invalid rinspace.yaml');
});

test('an unrelated status update cannot promote an older build', async () => {
	let state = createState();
	state.diagnostics = [{ id: 'latex', status: 'success', error: null, log: 'old' }];
	state.compileLatex = async () => {
		state = { ...state, revision: 2, diagnostics: [
			...state.diagnostics, { id: 'typst', status: 'error', error: 'unrelated', log: '' },
		] };
	};
	await expect(compileConfiguredProject({
		getState: () => state,
		resolveCompiler: () => ({ id: 'internal:latex' }),
		wait: async () => undefined,
		maxPollAttempts: 1,
	})).rejects.toThrow('did not publish');
});

test('a repeat build may produce the same log but a fresh compiler generation', async () => {
	let state = createState();
	state.generation = () => 1;
	state.diagnostics = [{ id: 'latex', status: 'success', error: null, log: 'unchanged' }];
	state.compileLatex = async () => { state = { ...state, revision: 2, generation: () => 2 }; };
	await expect(compileConfiguredProject({
		getState: () => state, resolveCompiler: () => ({ id: 'internal:latex' }), maxPollAttempts: 1,
	})).resolves.toMatchObject({ status: 'success' });
});

test('page references require a newly published, active map and a verified reverse lookup', async () => {
	const { watchMap } = await import('@extras/agents/rinspace/RinspaceAgentPreview');
	let publish = () => {};
	const remove = jest.fn();
	const service = {
		addListener: (listener: () => void) => { publish = listener; return remove; },
		isAvailable: () => true, clear: () => {}, getMainFilePath: () => '/书/主.tex',
		forward: () => ({ page: 5, rects: [{ x: 1, y: 2, width: 2, height: 4 }] }),
		reverse: jest.fn(() => ({ file: '章.tex', line: 3 })),
	};
	const watcher = watchMap(service);
	const stale = watcher.bind('/书/主.tex', () => true);
	publish();
	expect(stale('书/章.tex', 3)).toBeUndefined();
	const locate = watcher.bind('/书/主.tex', () => true);
	expect(locate('书/章.tex', 3)).toEqual({ page: 5, file: '书/章.tex', line: 3 });
	expect(service.reverse).toHaveBeenCalledWith(5, 2, 4);
	expect(locate('别处/章.tex', 3)).toBeUndefined();
	expect(watcher.bind('别的入口.tex', () => true)('书/章.tex', 3)).toBeUndefined();
	expect(watcher.bind('书/主.tex', () => false)('书/章.tex', 3)).toBeUndefined();
	publish();
	expect(locate('书/章.tex', 3)).toBeUndefined();
	watcher.dispose();
	expect(remove).toHaveBeenCalledTimes(1);
});


test('bounded compiler cancels exactly this generation and does not claim a late result', async () => {
	const { AgentBuildRunner } = await import('@extras/agents/rinspace/RinspaceAgentCompile');
	const notify = jest.fn();
	const runner = new AgentBuildRunner(notify);
	const state = createState();
	const abort = new AbortController();
	let seen: AbortSignal | undefined;
	state.compileLatex = async (_, signal) => {
		seen = signal;
		await new Promise<void>(done => signal?.addEventListener('abort', () => done()));
	};
	const opts = { getState: () => state, resolveCompiler: () => ({ id: 'internal:latex' }) };
	const task = runner.run({ ...opts, signal: abort.signal });
	await expect(runner.run(opts)).rejects.toThrow('已有');
	abort.abort();
	await expect(task).rejects.toThrow('取消');
	expect(seen?.aborted).toBe(true);
	expect(notify.mock.calls).toEqual([[true], [false]]);
	await expect(runner.run({ ...opts, resolveCompiler: () => ({ id: 'plugin:external' }) })).rejects.toThrow('内置');
	expect(state.compileExternal).not.toHaveBeenCalled();
	state.metadata!.mainFile = '../other/main.tex';
	await expect(runner.run(opts)).rejects.toThrow('范围');
});

test('a hung build expires even if a host fails to resolve', async () => {
	const { AgentBuildRunner } = await import('@extras/agents/rinspace/RinspaceAgentCompile');
	const state = createState();
	state.compileLatex = async () => new Promise(() => {});
	const runner = new AgentBuildRunner(() => {}, 12);
	await expect(runner.run({ getState: () => state, resolveCompiler: () => ({ id: 'internal:latex' }) })).rejects.toThrow('超时');
});

test('versioned preview distinguishes missing images, overflow and textless pages', async () => {
	const { layoutWarnings, inspectPage } = await import('@extras/agents/rinspace/RinspaceAgentLayout');
	expect(layoutWarnings("LaTeX Warning: File 'fig.png' not found on input line 2.\nOverfull \\hbox at lines 6--7",'main.tex')
		.map(x => x.source?.line)).toEqual([2,6]);
	const blocks = [{ value:'A title', x:20, y:15, w:77, h:16 }, { value:'x', x:93, y:40, w:20, h:12 }];
	const expected = { title:'B title', header:'required', contents:'Chapter' };
	expect(inspectPage(1,100,120,blocks,expected)).toHaveLength(3);
	expect(inspectPage(2,100,120,blocks,expected)[0].reason).toContain('页眉');
	expect(inspectPage(1,100,120,[],expected)[0].reason).toContain('无可核对');
});
