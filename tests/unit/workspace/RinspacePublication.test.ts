// SPDX-License-Identifier: AGPL-3.0-or-later
import { catalogProject, type ProjectWire } from '@extras/workspace/rinspace/RinspaceProjectCatalog';
import { publicationIsActive, publicationRead, publishManagedProject } from '@extras/workspace/rinspace/RinspacePublication';
import { loadRinspaceSession, RinspaceSignInRequiredError, type RinspaceNativeSession } from '@extras/workspace/rinspace/RinspaceSession';
import type { ProjectManagementIntent } from '@extras/workspace/rinspace/RinspaceProjectCreation';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({
	loadRinspaceSession: jest.fn(), RinspaceSignInRequiredError: class extends Error {},
}));
const source = 'a'.repeat(40), accepted = 'b'.repeat(40);
const session: RinspaceNativeSession = { status: 'authenticated', csrfToken: 'proof', user: { id: 'alice', sessionEpoch: 1, identityVersion: 1 }, currentSession: { sid: 'parent', version: 1 } };
const wire: ProjectWire = {
	id: 41, name: '9', fullName: 'a/9', rinspaceTitle: 'Author article', rinspaceContentType: 'article',
	description: 'Summary', private: true, archived: false, defaultBranch: 'main', objectFormat: 'sha1',
	access: 'owner', permissions: { pull: true, push: true, admin: false },
	management: { contentId: '9', slug: 'author-article', excerpt: 'Summary', coverUrl: '', sourceFormat: 'markdown', sourceVisibility: 'private', publicationStatus: 'published', tags: [{ id: '7', displayName: 'Math' }] },
};
const project = catalogProject(wire)!;
const input: ProjectManagementIntent = { title: 'Author article', excerpt: 'Summary', coverRef: '', sourceVisibility: 'private', publicationStatus: 'published', tagIds: ['7'], sourceCommit: source };
// Only the fetch Response methods exercised by these protocol tests are needed.
const response = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const native = jest.mocked(loadRinspaceSession);
const confirmSource = jest.fn(async () => true);
const waitForRetry = jest.fn(async () => undefined);
const run = (inspectOnly = false) => publishManagedProject({ project, input, session, signal: new AbortController().signal, assertCurrent: jest.fn(), confirmSource, waitForRetry, inspectOnly });
beforeEach(() => { jest.clearAllMocks(); native.mockResolvedValue(session); confirmSource.mockResolvedValue(true); });

test('unchanged exact active HTML and PDF avoid a metadata write and another render', async () => {
	global.fetch = jest.fn(async url => response(String(url).includes('/pdf') ? { sourceRevision: `git:${source}`, sha256: 'c'.repeat(64) } : { publicationCommit: source, publicationPending: false }));
	await expect(run()).resolves.toMatchObject({ repositoryId: '41', pendingCommit: source, publicationPending: false });
	expect(jest.mocked(fetch).mock.calls.every(([, options]) => !options?.method)).toBe(true);
});

test('an older PDF cannot turn an unchanged request into a false success', async () => {
	global.fetch = jest.fn(async (url, options) => {
		if (options?.method === 'PUT') return response({ repositoryId: '41', pendingCommit: accepted, publicationPending: true });
		return response(String(url).includes('/pdf') ? { sourceRevision: `git:${accepted}`, sha256: 'c'.repeat(64) } : { publicationCommit: source });
	});
	await expect(run()).resolves.toMatchObject({ pendingCommit: accepted, publicationPending: true });
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

function lostReply(overrides: Partial<ProjectWire> = {}) {
	global.fetch = jest.fn(async (url, options) => {
		if (options?.method === 'PUT') throw new TypeError('Failed to fetch');
		const path = String(url);
		if (path.includes('/projects/')) return response({ project: { ...wire, ...overrides }, ref: 'main', remoteHead: accepted });
		if (path.includes('/publication-progress')) return response({ state: 'running', author: { sourceCommit: accepted } });
		return response(path.includes('/pdf') ? { sourceRevision: `git:${source}`, sha256: 'c'.repeat(64) } : { publicationCommit: source, publicationPending: true });
	});
}

test('a lost accepted reply is reconciled by same-source reads with one PUT only', async () => {
	lostReply();
	await expect(run()).resolves.toMatchObject({ pendingCommit: accepted, publicationPending: true, publicationStatus: 'published' });
	expect(confirmSource).toHaveBeenCalledWith(accepted, expect.any(AbortSignal));
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test('different remote source files do not acknowledge an uncertain write', async () => {
	lostReply(); confirmSource.mockResolvedValue(false);
	await expect(run()).rejects.toThrow('not confirmed');
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test.each([
	{ access: 'collaborator' as const }, { id: 42 }, { rinspaceTitle: 'Another intent' },
])('an unrelated project or intent cannot confirm a lost reply: %p', async overrides => {
	lostReply(overrides);
	await expect(run()).rejects.toThrow('not confirmed');
	expect(confirmSource).not.toHaveBeenCalled();
});

test.each([
	{ ...session, user: { ...session.user, id: 'bob' } },
	{ ...session, currentSession: { sid: 'replacement', version: 1 } },
	{ ...session, user: { ...session.user, sessionEpoch: 2 } },
	{ ...session, user: { ...session.user, identityVersion: 2 } },
])('a replaced authority stops before any publication request', async replacement => {
	native.mockResolvedValue(replacement); global.fetch = jest.fn();
	await expect(run()).rejects.toThrow('account changed');
	expect(fetch).not.toHaveBeenCalled();
});

test('ordinary access-version rotation remains valid', async () => {
	native.mockResolvedValue({ ...session, currentSession: { ...session.currentSession, version: 2 } });
	lostReply();
	await expect(run()).resolves.toMatchObject({ pendingCommit: accepted });
});

test('an accepted Git write can be confirmed after Main metadata catches up', async () => {
	lostReply();
	const normal = global.fetch; let reads = 0;
	global.fetch = jest.fn(async (url, options) => {
		if (String(url).includes('/projects/') && ++reads < 3)
			return response({ project: { ...wire, rinspaceTitle: 'Previous projection' }, ref: 'main', remoteHead: accepted });
		return normal(url, options);
	});
	await expect(run()).resolves.toMatchObject({ pendingCommit: accepted, publicationPending: true });
	expect(reads).toBe(3);
	expect(waitForRetry).toHaveBeenCalledTimes(2);
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test('checking an uncertain result never sends another metadata write', async () => {
	lostReply();
	await expect(run(true)).resolves.toMatchObject({ pendingCommit: accepted });
	expect(jest.mocked(fetch).mock.calls.every(([, options]) => !options?.method)).toBe(true);
});

test('an explicitly rejected mutation is not retried or reclassified as accepted', async () => {
	global.fetch = jest.fn(async (_url, options) => options?.method === 'PUT' ? response({ error: 'forbidden' }, 403) : response({}));
	await expect(run()).rejects.toThrow('(403)');
	expect(confirmSource).not.toHaveBeenCalled();
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test('a rejected access proof is restored for the same parent before one metadata retry', async () => {
	let puts = 0;
	native.mockImplementation(async () => puts ? { ...session, csrfToken: 'renewed-proof', currentSession: { ...session.currentSession, version: 2 } } : session);
	global.fetch = jest.fn(async (_url, options) => {
		if (options?.method !== 'PUT') return response({});
		return ++puts === 1 ? response({ error: 'authentication_required' }, 401) : response({ repositoryId: '41', pendingCommit: accepted, publicationPending: true });
	});
	await expect(run()).resolves.toMatchObject({ pendingCommit: accepted });
	expect(puts).toBe(2);
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')[1][1]?.headers).toMatchObject({ 'X-Rinspace-CSRF': 'renewed-proof' });
});

test('a second rejected access proof stops without a retry loop', async () => {
	global.fetch = jest.fn(async (_url, options) => options?.method === 'PUT' ? response({ error: 'authentication_required' }, 401) : response({}));
	await expect(run()).rejects.toThrow('(401)');
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(2);
	expect(confirmSource).not.toHaveBeenCalled();
});

test('a replacement parent after a 401 cannot retry the metadata mutation', async () => {
	let rejected = false;
	native.mockImplementation(async () => rejected ? { ...session, currentSession: { sid: 'replacement', version: 1 } } : session);
	global.fetch = jest.fn(async (_url, options) => {
		if (options?.method === 'PUT') { rejected = true; return response({}, 401); }
		return response({});
	});
	await expect(run()).rejects.toThrow('account changed');
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test('a genuinely anonymous session after a 401 stops without a second write', async () => {
	let rejected = false;
	native.mockImplementation(async () => { if (rejected) throw new RinspaceSignInRequiredError(); return session; });
	global.fetch = jest.fn(async (_url, options) => {
		if (options?.method === 'PUT') { rejected = true; return response({}, 401); }
		return response({});
	});
	await expect(run()).rejects.toBeInstanceOf(RinspaceSignInRequiredError);
	expect(jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

test('a stalled safe status read times out without making a write', async () => {
	jest.useFakeTimers();
	try {
		global.fetch = jest.fn((_url, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })));
		const checked = expect(publicationRead('/api/content/owned/publication-progress', new AbortController().signal)).rejects.toThrow('timed out');
		await jest.advanceTimersByTimeAsync(15_000); await checked;
	} finally { jest.useRealTimers(); }
});

function stallResponseBody() {
 let received: AbortSignal | undefined;
 global.fetch = jest.fn(async (_url, options) => {
  received = options?.signal || undefined;
  return { ok: true, status: 200, json: () => new Promise((_resolve, reject) => {
   received?.addEventListener('abort', () => reject(received?.reason), { once: true });
  }) } as Response;
 });
 return () => received;
}

test('the safe read deadline also bounds a body which stalls after successful headers', async () => {
 jest.useFakeTimers();
 try {
  const received = stallResponseBody();
  let outcome = 'pending', failure: unknown;
  const reading = publicationRead('/api/content/owned/publication-progress', new AbortController().signal)
   .then(value => value.json()).then(() => { outcome = 'resolved'; }, error => { outcome = 'rejected'; failure = error; });
  await jest.advanceTimersByTimeAsync(15_000);
  expect(outcome).toBe('rejected');
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain('timed out');
  expect(received()?.aborted).toBe(true);
  await reading;
 } finally { jest.useRealTimers(); }
});

test('project cancellation still aborts the response body after its headers arrived', async () => {
 jest.useFakeTimers();
 try {
  const received = stallResponseBody(), controller = new AbortController();
  let failure: unknown;
  const reading = publicationRead('/api/content/owned/publication-progress', controller.signal)
   .then(value => value.json()).catch(error => { failure = error; });
  await jest.advanceTimersByTimeAsync(0);
  controller.abort(new Error('Project changed'));
  await jest.advanceTimersByTimeAsync(0);
  expect(received()?.aborted).toBe(true);
  expect((failure as Error)?.message).toBe('Project changed');
  await reading;
 } finally { jest.useRealTimers(); }
});

test('an already cancelled project does not start another safe read', async () => {
 const controller = new AbortController();controller.abort(new Error('Project changed'));
 global.fetch = jest.fn(async () => response({}));
 await expect(publicationRead('/api/content/owned/publication-progress', controller.signal)).rejects.toThrow('Project changed');
 expect(fetch).not.toHaveBeenCalled();
});


test.each([{ body: null, status: 200 }, { body: undefined, status: 204 }])('missing PDF evidence cannot confirm publication: %p', async pdf => {
 global.fetch = jest.fn(async url => String(url).endsWith('/pdf') ? response(pdf.body, pdf.status) : response({ publicationCommit: source, publicationPending: false }));
 await expect(publicationIsActive(project, source, 'published', new AbortController().signal)).resolves.toBe(false);
});
