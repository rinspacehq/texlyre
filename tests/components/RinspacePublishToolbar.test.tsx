// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ComponentProps } from 'react';
import type RinspaceProjectEdit from '@extras/workspace/rinspace/RinspaceProjectEdit';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import RinspacePublishToolbar from '@extras/workspace/rinspace/RinspacePublishToolbar';
import { saveProjectEditorDrafts } from '@src/services/EditorFileSaveService';
import { gitSyncService } from '@src/services/GitSyncService';
import { gitService } from '@src/services/GitService';
import type { RinspaceManagedWorkspaceRuntime } from '@extras/workspace/rinspace/RinspaceManagedWorkspace';
import type { WorkspaceCatalogProject } from '@src/workspace/contracts';
import type { ProjectManagementResult } from '@extras/workspace/rinspace/RinspaceProjectCreation';

const head = 'a'.repeat(40), pending = 'b'.repeat(40);
const mockProject: WorkspaceCatalogProject = {
  id: '41', name: 'Author article', description: '', repositoryLabel: 'a/9', contentType: 'article', defaultRef: 'main', private: true, access: 'owner',
  openIntent: { mode: 'managed', owner: 'a', repository: '9', ref: 'main' },
  management: { contentId: '9', slug: 'author-article', sourceFormat: 'markdown', sourceVisibility: 'private', publicationStatus: 'draft', tags: [], excerpt: '', coverUrl: '' },
};
const mockSavedIntent = jest.fn();
let mockResult: ProjectManagementResult = { repositoryId: '41', publicationPending: true, pendingCommit: pending, publicationStatus: 'published' };
jest.mock('@src/hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@src/hooks/useSecrets', () => ({ useSecrets: () => ({}) }));
jest.mock('@src/services/EditorDraftService', () => ({ editorDraftService: { listDirty: () => [] } }));
jest.mock('@src/services/EditorFileSaveService', () => ({ saveProjectEditorDrafts: jest.fn(async () => undefined) }));
jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'workspace' } }));
jest.mock('@src/services/GitService', () => ({ gitService: { getChanges: jest.fn(async () => []), mergeBranch: jest.fn(async () => ({ status: 'merged' })), commit: jest.fn(), resetAll: jest.fn() } }));
jest.mock('@src/services/GitSyncService', () => ({ gitSyncService: { push: jest.fn(async () => ({ canonicalOid: 'a'.repeat(40) })), fetchForMerge: jest.fn(async () => ({ remoteOid: 'b'.repeat(40), temporaryBranch: 'receipt' })), markFetchedSynced: jest.fn(), discardFetched: jest.fn() } }));
jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn(async () => ({ user: { id: 'alice' } })) }));
jest.mock('@extras/workspace/rinspace/RinspaceProjectCatalog', () => ({ catalogProject: () => mockProject }));
jest.mock('@extras/workspace/rinspace/RinspaceLegacyDraftRecovery', () => ({ __esModule: true, default: () => null }));
jest.mock('@extras/viewers/milkdown/MarkdownBookFiles', () => ({}));
jest.mock('@extras/workspace/rinspace/RinspaceProjectEdit', () => ({ __esModule: true, default: (props: ComponentProps<typeof RinspaceProjectEdit>) => <button onClick={async () => {
  props.onBusyChange?.(true);
  const intent = await props.beforeSave?.({ title: 'Author article', publicationStatus: 'published', excerpt: '', coverRef: '', sourceVisibility: 'private', tagIds: [] }, new AbortController().signal);
  mockSavedIntent(intent);
  await props.onSaved(mockResult);
}}>Publish manuscript</button> }));

const context = { binding: { workspaceId: 'workspace', repositoryId: '41', repositoryFullName: 'a/9', ref: 'refs/heads/main' }, identity: { actorId: 'alice' }, capabilities: ['read-source', 'write-source', 'push'] };
const runtime = { getCurrentContext: () => context, onContextInvalidated: () => () => {} } as unknown as RinspaceManagedWorkspaceRuntime;
beforeEach(() => {
  jest.clearAllMocks();
  mockResult = { repositoryId: '41', publicationPending: true, pendingCommit: pending, publicationStatus: 'published' };
  global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => String(url).includes('/projects/') ? { project: {}, ref: 'main' } : { state: 'rendering', author: { sourceCommit: pending } } })) as never;
});

test('a successful draft save leaves the form usable, including after closing and reopening', async () => {
  mockResult = { repositoryId: '41', publicationPending: false, pendingCommit: '', publicationStatus: 'draft' };
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Project information saved.');
  expect(screen.getByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
});

test('requires matching HTML and PDF before completing publication and restores the form afterwards', async () => {
  let artifactHead = head;
  global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => {
    const path = String(url);
    if (path.includes('/projects/')) return { project: {}, ref: 'main' };
    if (path.includes('/publication-progress')) return { state: 'published', author: { sourceCommit: pending } };
    if (path.endsWith('/pdf')) return { sourceRevision: `git:${artifactHead}`, sha256: 'c'.repeat(64) };
    return { publicationCommit: pending, publicationPending: false };
  } })) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Publication is being processed.');
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
  artifactHead = pending;
  await screen.findByText('Published', {}, { timeout: 5000 });
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
});

test('a failed publication restores the form with the server failure instead of reporting success', async () => {
  global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () =>
    String(url).includes('/projects/') ? { project: {}, ref: 'main' } :
      { state: 'failed', author: { sourceCommit: pending }, failure: { message: 'Invalid chapter reference' } },
  })) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Invalid chapter reference');
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
});

test('a settled 204 progress response still confirms the exact activated HTML and PDF', async () => {
  global.fetch = jest.fn(async (url) => {
    const path = String(url);
    if (path.includes('/publication-progress')) return { ok: true, status: 204 };
    return { ok: true, status: 200, json: async () => path.includes('/projects/') ? { project: {}, ref: 'main' } :
      path.endsWith('/pdf') ? { sourceRevision: `git:${pending}`, sha256: 'c'.repeat(64) } :
        { publicationCommit: pending, publicationPending: false } };
  }) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Published');
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
});

test('a settled progress response cannot confirm artifacts for an earlier commit', async () => {
  global.fetch = jest.fn(async (url) => {
    const path = String(url);
    if (path.includes('/publication-progress')) return { ok: true, status: 204 };
    return { ok: true, status: 200, json: async () => path.includes('/projects/') ? { project: {}, ref: 'main' } :
      path.endsWith('/pdf') ? { sourceRevision: `git:${head}`, sha256: 'c'.repeat(64) } :
        { publicationCommit: head, publicationPending: false } };
  }) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Publication is being processed.');
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
});

test('shows the author publishing action without Gitea admin and opening/cancelling does not save or push', async () => {
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
  expect(saveProjectEditorDrafts).not.toHaveBeenCalled();
  expect(gitSyncService.push).not.toHaveBeenCalled();
});

test('saves drafts before Push, passes its exact receipt, and retains processing state instead of claiming publication', async () => {
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await waitFor(() => expect(mockSavedIntent).toHaveBeenCalledWith({ sourceCommit: head }));
  expect(jest.mocked(saveProjectEditorDrafts).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(gitSyncService.push).mock.invocationCallOrder[0]);
  await waitFor(() => expect(gitSyncService.markFetchedSynced).toHaveBeenCalled());
  expect(gitService.resetAll).not.toHaveBeenCalled();
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
  expect(await screen.findByText('Publication is being processed.')).toBeInTheDocument();
});
