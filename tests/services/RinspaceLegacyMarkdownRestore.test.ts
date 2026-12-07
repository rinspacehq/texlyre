// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { deleteDB, openDB } from 'idb';
import { fileStoreService } from '@src/services/FileStoreService';
import { quotaService } from '@src/services/QuotaService';
import { editorDraftService } from '@src/services/EditorDraftService';
import { hostFileEditorService } from '@src/services/HostFileEditorService';
import { authService } from '@src/services/AuthService';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';
import { legacyDraftBelongs, loadLegacyMarkdownDrafts, type LegacyMarkdownDraft } from '@extras/workspace/rinspace/RinspaceLegacyMarkdownDraft';
import { restoreLegacyMarkdownDraft } from '@extras/workspace/rinspace/RinspaceLegacyMarkdownRestore';
import type { WorkspaceCatalogProject } from '@src/workspace/contracts';

jest.mock('@src/services/AuthService', () => ({ authService: { getProjectById: jest.fn() } }));
jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn() }));
jest.mock('@src/services/FileHandlerService', () => ({ fileHandlerService: {
  mirrorFiles: jest.fn(async () => ({ entries: [{ reason: 'not-linked' }] })),
  removeFromDisk: jest.fn(async () => undefined), hasWorkspacePermissionPending: () => false,
  rememberPermissionPendingOriginal: jest.fn(),
} }));
const projectId = 'legacy-recovery';
const project = { id: '41', contentType: 'article', management: { contentId: '9', slug: 'article-nine', sourceFormat: 'markdown' } } as WorkspaceCatalogProject;
const draft: LegacyMarkdownDraft = { version: 1, key: 'alice:milkdown:blog-markdown:article-nine', kind: 'blog-markdown', markdown: '# Recovered\n\n中文 $x^2$\n', title: 'Recovered', savedAt: 10, editSlug: 'article-nine' };
let unregister: (() => void) | undefined;
beforeEach(async () => {
  jest.spyOn(global, 'structuredClone').mockImplementation(value => deserialize(serialize(value)));
  jest.spyOn(quotaService, 'ensureSpace').mockResolvedValue();
  jest.mocked(loadRinspaceSession).mockResolvedValue({ user: { id: 'alice' } } as never);
  jest.spyOn(authService, 'getProjectById').mockResolvedValue({ managedBuild: { status: 'valid', entry: 'main.md' } } as never);
  jest.mocked(crypto.subtle.digest).mockImplementation(async (_algorithm, bytes) => Uint8Array.from(createHash('sha256').update(new Uint8Array(bytes as ArrayBuffer)).digest()).buffer);
  fileStoreService.setProjectId(projectId);
  await fileStoreService.initialize();
  await fileStoreService.db!.put('files', { id: 'main', path: '/main.md', name: 'main.md', type: 'file', content: '# Current\n', lastModified: 1 });
  localStorage.clear();
  window.history.replaceState({}, '', '/editor/');
  global.fetch = jest.fn(async () => ({ ok: true, status: 204 })) as never;
});
afterEach(async () => {
  unregister?.(); unregister = undefined;
  editorDraftService.discard({ projectId, fileId: 'main' });
  await fileStoreService.cleanup();
  await deleteDB(`texlyre-project-${projectId}`);
  await deleteDB('rinspace-milkdown-autosave');
  jest.restoreAllMocks();
});

test('restores an inactive document as an unsaved draft and retains its original recovery entry', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const source = { ...draft, repositoryFiles: [{ path: `assets/images/${sha256}.png`, mediaType: 'image/png', sha256, content: btoa(String.fromCharCode(...bytes)) }] };
  const key = 'rinspace:milkdown-autosave:recovery';
  localStorage.setItem(key, JSON.stringify(source));
  expect(await restoreLegacyMarkdownDraft('alice', projectId, project, source, '# Current\n')).toBe('/main.md');
  expect(editorDraftService.peek({ projectId, fileId: 'main' })?.document.toString()).toBe(source.markdown);
  expect(editorDraftService.peek({ projectId, fileId: 'main' })?.dirty).toBe(true);
  expect((await fileStoreService.getFile('main'))?.content).toBe('# Current\n');
  expect(await fileStoreService.getFileByPath(`/${source.repositoryFiles[0].path}`)).toBeDefined();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(source);
  expect(fetch).not.toHaveBeenCalled();
});

test('rejects stale source, other actors, and corrupt assets without replacing the manuscript', async () => {
  await expect(restoreLegacyMarkdownDraft('alice', projectId, project, draft, 'stale')).rejects.toThrow('changed');
  await expect(restoreLegacyMarkdownDraft('bob', projectId, project, draft, '# Current\n')).rejects.toThrow('account');
  const corrupt = { ...draft, repositoryFiles: [{ path: `assets/images/${'0'.repeat(64)}.png`, mediaType: 'image/png', sha256: '0'.repeat(64), content: btoa('wrong bytes') }] };
  await expect(restoreLegacyMarkdownDraft('alice', projectId, project, corrupt, '# Current\n')).rejects.toThrow('checksum');
  expect(editorDraftService.peek({ projectId, fileId: 'main' })).toBeUndefined();
  expect((await fileStoreService.getFile('main'))?.content).toBe('# Current\n');
});

test('uses the host transaction for an open document and preserves unrelated recovery drafts', async () => {
  let text = '# Current\n';
  const apply = jest.fn((changes) => { text = changes[0].insert; return text; });
  unregister = hostFileEditorService.registerAdapter(projectId, 'main', { read: () => text, apply });
  await restoreLegacyMarkdownDraft('alice', projectId, project, draft, text);
  expect(text).toBe(draft.markdown);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(legacyDraftBelongs({ ...draft, key: 'mallory:milkdown:blog-markdown:article-nine' }, 'alice', project)).toBe(false);
  expect(legacyDraftBelongs({ ...draft, editSlug: 'other-project' }, 'alice', project)).toBe(false);
});

test('reads existing IndexedDB recovery and selects the latest same-account draft without writes', async () => {
  const db = await openDB('rinspace-milkdown-autosave', 1, { upgrade: database => database.createObjectStore('drafts', { keyPath: 'key' }) });
  await db.put('drafts', draft);
  db.close();
  localStorage.setItem('rinspace:milkdown-autosave:newer', JSON.stringify({ ...draft, savedAt: 20, markdown: '# Latest' }));
  localStorage.setItem('rinspace:milkdown-autosave:other', JSON.stringify({ ...draft, key: 'other:milkdown:blog-markdown:article-nine' }));
  const results = await loadLegacyMarkdownDrafts('alice', project, new AbortController().signal);
  expect(results).toHaveLength(1);
  expect(results[0].markdown).toBe('# Latest');
  const unchanged = await openDB('rinspace-milkdown-autosave', 1);
  expect(await unchanged.get('drafts', draft.key)).toEqual(draft);
  unchanged.close();
});
