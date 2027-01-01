/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://rinspace.com/editor/"}
 */
// SPDX-License-Identifier: AGPL-3.0-or-later
import { appEntryFile, rememberAppFile } from '@extras/workspace/rinspace/RinspaceAppEntry';
import { appWriterChannel, connectAppWriter, saveForApp } from '@extras/workspace/rinspace/RinspaceAppWriter';
import { saveProjectEditorDrafts } from '@src/services/EditorFileSaveService';
import { gitService } from '@src/services/GitService';
import { gitSyncService } from '@src/services/GitSyncService';
import type { WorkspaceCatalogProject } from '@src/workspace/contracts';
import { waitFor } from '@testing-library/react';

jest.mock('@src/services/EditorDraftService', () => ({ editorDraftService: { listDirty: () => [], subscribe: () => () => {} } }));
jest.mock('@src/services/EditorFileSaveService', () => ({ saveProjectEditorDrafts: jest.fn() }));
jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'workspace' } }));
jest.mock('@src/services/GitService', () => ({ gitService: { getHeadOid: jest.fn(), getChanges: jest.fn(), commit: jest.fn() } }));
jest.mock('@src/services/GitSyncService', () => ({ gitSyncService: { loadConfig: jest.fn(), preparePush: jest.fn(), push: jest.fn() } }));
jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: async () => ({ user: { id: 'me' } }) }));
jest.mock('@extras/workspace/rinspace/RinspaceProjectCatalog', () => ({ catalogProject: (project: unknown) => project }));

const channel = 'aaaaaaaa-1234-4abc-8abc-000000000000';
const url = '/editor/?mode=managed&owner=b&repository=99&ref=main&start=body&appWriter=' + channel;
const project: WorkspaceCatalogProject = {
  id: '41', name: 'Math', description: '', repositoryLabel: 'b/99', contentType: 'book', defaultRef: 'main', private: true, access: 'owner',
  openIntent: { mode: 'managed', owner: 'b', repository: '99', ref: 'main' },
  management: { contentId: '99', slug: 'math', sourceFormat: 'markdown', sourceVisibility: 'private', publicationStatus: 'draft', tags: [], excerpt: '', coverUrl: '' },
};
const options = { project, projectId: 'workspace', actor: 'me', active: () => true, busy: () => false, user: null, secrets: { getSecret: jest.fn() } };
const base = 'a'.repeat(40), saved = 'b'.repeat(40);
const bridge = { postMessage: jest.fn() };
const originalFetch = globalThis.fetch;
const originalTimeout = AbortSignal.timeout;
let head: string;
let remote: string;
let ancestor: string;
let paths: string[];
let commits: string[];

beforeEach(() => {
  jest.resetAllMocks();
  localStorage.clear();
  history.replaceState({}, '', url);
  Object.defineProperty(window, 'ReactNativeWebView', { configurable: true, value: bridge });
  if (!AbortSignal.timeout) AbortSignal.timeout = () => new AbortController().signal;
  head = remote = ancestor = base;
  paths = ['chapters/intro.md'];
  commits = [];
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({
    project: { ...project, permissions: { push: true } }, ref: 'main', remoteHead: remote,
  }) } as Response));
  (gitSyncService.loadConfig as jest.Mock).mockImplementation(async () => ({
    providerId: 'rinspace-gitea-session', managed: true, repositoryId: 'b/99', branch: 'main',
    syncBase: { localOid: ancestor, remoteOid: ancestor },
  }));
  (gitService.getHeadOid as jest.Mock).mockImplementation(async () => head);
  (gitService.getChanges as jest.Mock).mockImplementation(async () => paths.map(path => ({ path })));
  (gitService.commit as jest.Mock).mockImplementation(async () => {
    paths = [];
    head = commits.length ? 'c'.repeat(40) : saved;
    commits.push(head);
    return head;
  });
  (gitSyncService.preparePush as jest.Mock).mockImplementation(async () => ({
    repositoryId: 'b/99', remoteHead: remote, localHead: head, localBranch: 'main', remoteBranch: 'main',
    commits: commits.map(oid => ({ oid })),
  }));
  (gitSyncService.push as jest.Mock).mockImplementation(async () => ({ canonicalOid: remote = ancestor = head }));
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  AbortSignal.timeout = originalTimeout;
  Reflect.deleteProperty(window, 'ReactNativeWebView');
  localStorage.clear();
});

test('first page follows the actual book order and a missing resume target falls back to the manifest', async () => {
  const first = jest.fn(async () => '/custom/start.md');
  const open = (id: string) => appEntryFile(id, 'b/99', async file => file !== '/removed.md', first);
  expect(await open('workspace')).toBe('/custom/start.md');
  rememberAppFile('workspace', '/another/chapter.md');
  expect(await open('workspace')).toBe('/another/chapter.md');
  expect(await open('other-account')).toBe('/custom/start.md');
  rememberAppFile('workspace', '/removed.md');
  expect(await open('workspace')).toBeUndefined();
  history.replaceState({}, '', url.replace('&start=body', ''));
  expect(await open('existing')).toBeUndefined();
  history.replaceState({}, '', url.replace('owner=b', 'owner=a'));
  expect(await appEntryFile('article', 'a/99', async () => true, first)).toBeUndefined();
  expect(first).toHaveBeenCalledTimes(2);
});

test('normal browser and mismatched destinations cannot activate App mode', () => {
  expect(appWriterChannel(location, project)?.channel).toEqual(channel);
  for (const change of ['&appWriter=' + channel, '&repository=101', '&owner=a', '&mode=other']) {
    history.replaceState({}, '', url + change);
    expect(appWriterChannel(location, project)).toBeUndefined();
  }
  history.replaceState({}, '', url);
  Reflect.deleteProperty(window, 'ReactNativeWebView');
  expect(connectAppWriter(options)).toBeUndefined();
  expect(document.documentElement.dataset.appWriter).toBeUndefined();
});

test('an exit saves, previews and syncs the exact private draft only', async () => {
  expect(await saveForApp(options, false)).toBe('local');
  expect(gitService.commit).not.toHaveBeenCalled();
  expect(await saveForApp(options, true)).toBe('synced');
  expect(saveProjectEditorDrafts).toHaveBeenCalledTimes(2);
  expect(gitSyncService.push).toHaveBeenCalledWith('workspace', options.secrets,
    expect.objectContaining({ localHead: saved, remoteHead: base }));
  expect(await saveForApp(options, true)).toBe('synced');
  expect(gitSyncService.push).toHaveBeenCalledTimes(1);
});

test('a failed push can retry after more typing without including unrelated commits', async () => {
  (gitSyncService.push as jest.Mock).mockRejectedValueOnce(new Error('Disconnected'));
  expect(await saveForApp(options, true)).toBe('local');
  paths.push('chapters/continued.md');
  expect(await saveForApp(options, true)).toBe('synced');
  expect(gitSyncService.push).toHaveBeenCalledTimes(2);
});

test('do not silently commit changed metadata, unrelated history, public work, changed accounts or concurrent cloud edits', async () => {
  paths = ['/rinspace.yaml'];
  expect(await saveForApp(options, true)).toBe('local');
  paths = ['main.md'];
  head = saved;
  expect(await saveForApp(options, true)).toBe('local');
  head = base;
  expect(await saveForApp({ ...options, project: { ...project, private: false } }, true)).toBe('local');
  expect(await saveForApp({ ...options, actor: 'other' }, true)).toBe('failed');
  remote = saved;
  expect(await saveForApp(options, true)).toBe('local');
  paths = [];
  expect(await saveForApp(options, true)).toBe('local');
  expect(gitService.commit).not.toHaveBeenCalled();
  expect(gitSyncService.push).not.toHaveBeenCalled();
});

test('save failures and concurrent activity never return a successful receipt', async () => {
  expect(await saveForApp({ ...options, busy: () => true }, true)).toBe('busy');
  (saveProjectEditorDrafts as jest.Mock).mockRejectedValueOnce(new Error('Unfinished composition'));
  expect(await saveForApp(options, true)).toBe('failed');
  (gitSyncService.push as jest.Mock).mockResolvedValueOnce({ canonicalOid: base });
  expect(await saveForApp(options, true)).toBe('failed');
});

test('commands cannot be replayed or cross an editor instance boundary', async () => {
  const connected = connectAppWriter(options)!;
  try {
    const command = (value: string) => window.dispatchEvent(new CustomEvent('rinspace.app.writer.v1', {
      detail: { channel: value, request: 1, leaving: false },
    }));
    command('another'); command(channel); command(channel);
    await waitFor(() => expect(bridge.postMessage).toHaveBeenCalledTimes(2));
    expect(saveProjectEditorDrafts).toHaveBeenCalledTimes(1);
    const packets = bridge.postMessage.mock.calls.map(([data]) => JSON.parse(data));
    expect(packets[1]).toMatchObject({ actor: 'me', owner: 'b', repository: '99', type: 'saved', request: 1, state: 'local' });
  } finally { connected.dispose(); }
  expect(document.documentElement.dataset.appWriter).toBeUndefined();
});
