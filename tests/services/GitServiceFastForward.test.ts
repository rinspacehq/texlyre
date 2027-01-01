import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as git from 'isomorphic-git';

const mockDirectories: string[] = [];
let mockOnAdvance: (() => Promise<void>) | undefined;
let mockFileSystem: { fs: { promises: typeof fs.promises }; flush(): Promise<void> };
jest.mock('@src/services/GitFileSystemService', () => ({
 gitFileSystemService: { get: () => mockFileSystem },
}));
jest.mock('@src/services/FileStoreService', () => ({
 fileStoreService: { getCurrentProjectId: () => 'project-ff', getAllFiles: () => [] },
}));
jest.mock('@src/services/FileHandlerService', () => ({
 fileHandlerService: {
  withoutMirroring: async (action: () => Promise<unknown>) => action(),
  mirrorFiles: jest.fn(), removeFromDisk: jest.fn(),
 },
}));
import { gitService } from '@src/services/GitService';

const author = { name: 'Merge regression', email: 'merge@example.invalid' };
const draft = 'type: blog\nstatus: draft\n';
const published = 'type: blog\nstatus: published\n';
async function fixture() {
 const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'texlyre-merge-test-'));
 mockDirectories.push(directory);
 const rooted = (file: string) => {
  const resolved = path.resolve(directory, `.${file.startsWith('/') ? file : `/${file}`}`);
  if (resolved !== directory && !resolved.startsWith(`${directory}/`)) throw Error('Test path escaped');
  return resolved;
 };
 // Keep the application's virtual root contract while using the real Git
 // engine and real files, entirely below this test's temporary directory.
 const client = { promises: new Proxy(fs.promises, {
  get(target, property) {
   const method: unknown = Reflect.get(target, property);
   if (typeof method !== 'function') return method;
   return async (file: string, ...args: unknown[]) => {
    if (['rename', 'copyFile', 'link'].includes(String(property)) && typeof args[0] === 'string') args[0] = rooted(args[0]);
    const result: unknown = await Reflect.apply(method, target, [rooted(file), ...args]);
    if (property === 'writeFile' && file.endsWith('/refs/heads/main') && mockOnAdvance) {
     const edit = mockOnAdvance; mockOnAdvance = undefined; await edit();
    }
    return result;
   };
  },
 }) };
 mockFileSystem = { fs: client, flush: async () => undefined };
 const options = { fs: client, dir: '/' };
 await git.init({ ...options, defaultBranch: 'main' });
 await client.promises.writeFile('/rinspace.yaml', draft, 'utf8');
 await client.promises.writeFile('/main.md', '# Retain the manuscript\n', 'utf8');
 await git.add({ ...options, filepath: '.' });
 const initial = await git.commit({ ...options, message: 'Manuscript', author });
 await git.branch({ ...options, ref: 'publication-receipt', checkout: true });
 await client.promises.writeFile('/rinspace.yaml', published, 'utf8');
 await git.add({ ...options, filepath: 'rinspace.yaml' });
 const remote = await git.commit({ ...options, message: 'Update presentation', author });
 await git.checkout({ ...options, ref: 'main' });
 return { fs: client, options, initial, remote };
}

afterEach(async () => {
 mockOnAdvance = undefined;
 for (const directory of mockDirectories.splice(0)) await fs.promises.rm(directory, { recursive: true, force: true });
});

test('human input arriving during the fast-forward survives the non-forced checkout', async () => {
 const { fs } = await fixture();
 const typed = '# Human input during merge\n';
 mockOnAdvance = async () => { await fs.promises.writeFile('/main.md', typed, 'utf8'); };
 await gitService.mergeBranch('project-ff', 'publication-receipt', null);
 expect(await fs.promises.readFile('/main.md', 'utf8')).toBe(typed);
 expect(await fs.promises.readFile('/rinspace.yaml', 'utf8')).toBe(published);
 expect(await gitService.getChanges('project-ff')).toEqual([{ path: 'main.md', type: 'modified' }]);
});

test('a concurrent edit of the same presentation is retained and reported as a conflict', async () => {
 const { fs } = await fixture();
 const typed = 'type: blog\nstatus: draft\n# My unsaved setting\n';
 mockOnAdvance = async () => { await fs.promises.writeFile('/rinspace.yaml', typed, 'utf8'); };
 await expect(gitService.mergeBranch('project-ff', 'publication-receipt', null)).rejects.toThrow();
 expect(await fs.promises.readFile('/rinspace.yaml', 'utf8')).toBe(typed);
});

test('a real fast-forward adopts presentation bytes and leaves the next publish clean', async () => {
 const { fs, options, remote } = await fixture();
 const result = await gitService.mergeBranch('project-ff', 'publication-receipt', null);
 expect(result).toMatchObject({ status: 'merged', fastForward: true, oid: remote });
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(remote);
 expect(await fs.promises.readFile('/rinspace.yaml', 'utf8')).toBe(published);
 expect(await gitService.getChanges('project-ff')).toEqual([]);
 expect(await git.statusMatrix(options)).toEqual([
  ['main.md', 1, 1, 1], ['rinspace.yaml', 1, 1, 1],
 ]);
});

test('an unsaved manuscript still blocks the merge and survives unchanged', async () => {
 const { fs, options, initial } = await fixture();
 const unsaved = '# Human draft not committed\n';
 await fs.promises.writeFile('/main.md', unsaved, 'utf8');
 await expect(gitService.mergeBranch('project-ff', 'publication-receipt', null)).rejects.toThrow('Commit or restore');
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(initial);
 expect(await fs.promises.readFile('/main.md', 'utf8')).toBe(unsaved);
 expect(await fs.promises.readFile('/rinspace.yaml', 'utf8')).toBe(draft);
});

test('conditional commit pins the verified tree and checks both sides of an edit', async () => {
 const { fs, options } = await fixture();
 await fs.promises.writeFile('/main.md', 'First edit', 'utf8');
 const decode = (bytes: Uint8Array | null) => bytes ? new TextDecoder().decode(bytes) : null;
 const oid = await gitService.commit('project-ff', 'Scoped edit', null, async (path, before, after) => {
  expect(path).toBe('main.md');
  expect(decode(before)).toBe('# Retain the manuscript\n');
  expect(decode(after)).toBe('First edit');
 });
 expect(decode((await git.readBlob({ ...options, oid, filepath: 'main.md' })).blob)).toBe('First edit');
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(oid);
});

test('a rejected mixed change is neither staged nor committed', async () => {
 const { fs, options, initial } = await fixture();
 await fs.promises.writeFile('/main.md', 'Draft', 'utf8');
 await fs.promises.writeFile('/extra.md', 'Author', 'utf8');
 await expect(gitService.commit('project-ff', 'Scope', null, async path => {
  if (path !== 'main.md') throw new Error('Unrelated');
 })).rejects.toThrow('Unrelated');
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(initial);
 expect(await git.statusMatrix(options)).toContainEqual(['extra.md', 0, 2, 0]);
});

test('new typing during verification cannot enter the branch', async () => {
 const { fs, options, initial } = await fixture();
 await fs.promises.writeFile('/main.md', 'First edit', 'utf8');
 await expect(gitService.commit('project-ff', 'Scope', null, async () => {
  await fs.promises.writeFile('/main.md', 'Concurrent edit', 'utf8');
 })).rejects.toThrow('changed during staging');
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(initial);
 expect(await fs.promises.readFile('/main.md', 'utf8')).toBe('Concurrent edit');
});

test('preview binds paths, branch, HEAD and live authoring scope before committing', async () => {
 const { fs, options, initial } = await fixture();
 await fs.promises.writeFile('/main.md', 'Final text', 'utf8');
 const branch = await gitService.getCurrentBranch('project-ff');
 if (!branch) throw Error('Fixture needs a branch');
 const expected = { head: initial, branch, paths: ['main.md'], active: () => true };
 for (const altered of [{ paths: [] }, { branch: 'other' }, { head: null }, { active: () => false }]) {
  await expect(gitService.commit('project-ff', 'Scope', null, async () => {}, { ...expected, ...altered }))
   .rejects.toThrow('preview expired');
  expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(initial);
 }
 let current = true;
 await expect(gitService.commit('project-ff', 'Scope', null, async () => { current = false; },
  { ...expected, active: () => current })).rejects.toThrow('preview expired');
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(initial);
 const oid = await gitService.commit('project-ff', 'Scope', null, async () => {}, expected);
 expect(await git.resolveRef({ ...options, ref: 'HEAD' })).toBe(oid);
});

describe('mobile managed workspace', () => {
 afterEach(() => { jest.restoreAllMocks(); });
 test.each(['clean', 'dirty', 'pending', 'diverged', 'stale fetch'])('reopening a %s tree', async state => {
  const { initial, remote, fs, options } = await fixture();
  const { refreshAppSource } = await import('@extras/workspace/rinspace/RinspaceAppSync');
  const { gitSyncService: sync } = await import('@src/services/GitSyncService');
  const config = {
   providerId: 'rinspace-gitea-session', repositoryId: 'b/123', repositoryLabel: 'b/123',
   branch: 'main', credentialSource: 'history' as const, managed: true, syncBase: { localOid: initial, remoteOid: initial },
  };
  const fetched = {
   temporaryBranch: 'publication-receipt', providerName: 'Gitea', repositoryLabel: 'b/123',
   remoteBranch: 'main', remoteOid: state === 'stale fetch' ? initial : remote, localOid: remote,
  };
  const fetch = jest.spyOn(sync, 'fetchForMerge').mockResolvedValue(fetched);
  const seen = jest.spyOn(sync, 'markFetchedSynced').mockResolvedValue();
  const discard = jest.spyOn(sync, 'discardFetched').mockResolvedValue();
  if (['dirty', 'pending', 'diverged'].includes(state)) {
   await fs.promises.writeFile('/main.md', 'My edits', 'utf8');
   if (state !== 'dirty') {
    await git.add({ ...options, filepath: 'main.md' });
    const local = await git.commit({ ...options, message: 'Keep local', author });
    if (state === 'diverged') config.syncBase = { localOid: local, remoteOid: local };
   }
  }
  const before = await gitService.getHeadOid('project-ff');
  await refreshAppSource('project-ff', config, remote, { getSecret: jest.fn() }, new AbortController().signal);
  const clean = state === 'clean';
  expect(await gitService.getHeadOid('project-ff')).toEqual(clean ? remote : before);
  expect(await fs.promises.readFile('/rinspace.yaml', 'utf8')).toBe(clean ? published : draft);
  if (['dirty', 'pending', 'diverged'].includes(state)) expect(await fs.promises.readFile('/main.md', 'utf8')).toBe('My edits');
  expect(seen).toHaveBeenCalledTimes(clean ? 1 : 0);
  expect(fetch).toHaveBeenCalledTimes(['dirty', 'pending'].includes(state) ? 0 : 1);
  expect(discard).toHaveBeenCalledTimes(fetch.mock.calls.length);
 });
});
