// SPDX-License-Identifier: AGPL-3.0-or-later
import { isTemplateBookTitleChange } from '@extras/workspace/rinspace/RinspacePublication';
import type { ComponentProps } from 'react';
import type RinspaceProjectEdit from '@extras/workspace/rinspace/RinspaceProjectEdit';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RinspacePublishToolbar from '@extras/workspace/rinspace/RinspacePublishToolbar';
import { saveProjectEditorDrafts } from '@src/services/EditorFileSaveService';
import { gitSyncService } from '@src/services/GitSyncService';
import { gitService } from '@src/services/GitService';
import type { RinspaceManagedWorkspaceRuntime } from '@extras/workspace/rinspace/RinspaceManagedWorkspace';
import type { WorkspaceCatalogProject } from '@src/workspace/contracts';
import type { ProjectManagementResult } from '@extras/workspace/rinspace/RinspaceProjectCreation';
import { rinspaceAuthoringActivity } from '@extras/workspace/rinspace/RinspaceAuthoringActivity';

const head = 'a'.repeat(40), pending = 'b'.repeat(40);
const mockProject: WorkspaceCatalogProject = {
  id: '41', name: 'Author article', description: '', repositoryLabel: 'a/9', contentType: 'article', defaultRef: 'main', private: true, access: 'owner',
  openIntent: { mode: 'managed', owner: 'a', repository: '9', ref: 'main' },
  management: { contentId: '9', slug: 'author-article', sourceFormat: 'markdown', sourceVisibility: 'private', publicationStatus: 'draft', tags: [], excerpt: '', coverUrl: '' },
};
let mockCatalogProject = mockProject;
let mockAcceptedProject: WorkspaceCatalogProject | undefined;
const mockSavedIntent = jest.fn();
let mockResult: ProjectManagementResult = { repositoryId: '41', publicationPending: true, pendingCommit: pending, publicationStatus: 'published' };
jest.mock('@src/hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@src/hooks/useSecrets', () => ({ useSecrets: () => ({}) }));
jest.mock('@src/services/EditorDraftService', () => ({ editorDraftService: { listDirty: () => [] } }));
jest.mock('@src/services/EditorFileSaveService', () => ({ saveProjectEditorDrafts: jest.fn(async () => undefined) }));
jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'workspace' } }));
jest.mock('@src/services/GitService', () => ({ gitService: { getHeadOid: jest.fn(async () => 'a'.repeat(40)), getChanges: jest.fn(async () => []), compareFile: jest.fn(), mergeBranch: jest.fn(async () => ({ status: 'merged' })), commit: jest.fn(), resetAll: jest.fn() } }));
jest.mock('@src/services/GitSyncService', () => ({ gitSyncService: { push: jest.fn(async () => ({ canonicalOid: 'a'.repeat(40) })), fetchForMerge: jest.fn(async () => ({ remoteOid: 'b'.repeat(40), temporaryBranch: 'receipt' })), markFetchedSynced: jest.fn(), discardFetched: jest.fn() } }));
jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn(async () => ({ user: { id: 'alice' } })) }));
jest.mock('@extras/workspace/rinspace/RinspaceProjectCatalog', () => ({ catalogProject: () => mockCatalogProject }));
jest.mock('@extras/workspace/rinspace/RinspaceLegacyDraftRecovery', () => ({ __esModule: true, default: () => null }));
jest.mock('@extras/viewers/milkdown/MarkdownBookFiles', () => ({}));
jest.mock('@extras/workspace/rinspace/RinspaceProjectEdit', () => ({ __esModule: true, default: (props: ComponentProps<typeof RinspaceProjectEdit>) => <><output>{props.project.management?.publicationStatus}:{props.project.management?.excerpt}</output><button disabled={props.disabled} onClick={async () => {
  props.onBusyChange?.(true);
  try {
  const intent = await props.beforeSave?.({ title: 'Author article', publicationStatus: 'published', excerpt: '', coverRef: '', sourceVisibility: 'private', tagIds: [] }, new AbortController().signal);
  mockSavedIntent(intent);
  await props.onSaved(mockResult, mockAcceptedProject);
  } catch (error) { mockSavedIntent(error); props.onBusyChange?.(false); }
}}>Publish manuscript</button></> }));

const context = { binding: { workspaceId: 'workspace', repositoryId: '41', repositoryFullName: 'a/9', ref: 'refs/heads/main' }, identity: { actorId: 'alice' }, capabilities: ['read-source', 'write-source', 'push'] };
const runtime = { getCurrentContext: () => context, onContextInvalidated: () => () => {} } as unknown as RinspaceManagedWorkspaceRuntime;
beforeEach(() => {
  jest.clearAllMocks();
  mockCatalogProject = mockProject; mockAcceptedProject = undefined;
  mockResult = { repositoryId: '41', publicationPending: true, pendingCommit: pending, publicationStatus: 'published' };
  global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => String(url).includes('/projects/') ? { project: {}, ref: 'main' } : { state: 'rendering', author: { sourceCommit: pending } } })) as never;
});

test('a successful draft save leaves the form usable, including after closing and reopening', async () => {
  mockResult = { repositoryId: '41', publicationPending: false, pendingCommit: '', publicationStatus: 'draft' };
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  const trigger = await screen.findByRole('button', { name: 'Publish', exact: true });
  expect(trigger).toHaveTextContent('Publish');
  expect(trigger).toHaveClass('primary', 'editor-tab-action');
  expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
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

test('shows accepted processing immediately while local synchronization is still waiting', async () => {
  let finish!: (value: Awaited<ReturnType<typeof gitSyncService.fetchForMerge>>) => void;
  jest.mocked(gitSyncService.fetchForMerge).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  expect(await screen.findByText('Publication is being processed.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  finish({ remoteOid: pending, localOid: pending, temporaryBranch: 'receipt', providerName: 'Rinspace', repositoryLabel: 'a/9', remoteBranch: 'main' });
  await waitFor(() => expect(gitSyncService.markFetchedSynced).toHaveBeenCalled());
});

test('shows a queue stage without claiming the active document is ready', async () => {
  global.fetch = jest.fn(async url => ({ ok: true, status: 200, json: async () => String(url).includes('/projects/')
    ? { project: {}, ref: 'main' } : { state: 'queued', author: { sourceCommit: pending } } })) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  expect(await screen.findByText('Waiting for typesetting...')).toBeVisible();
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
});

test('an accepted receipt for the current local commit does not download it again', async () => {
  mockResult = { repositoryId: '41', publicationPending: true, pendingCommit: head, publicationStatus: 'published' };
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  expect(await screen.findByText('Publication is being processed.')).toBeVisible();
  await waitFor(() => expect(gitService.getHeadOid).toHaveBeenCalled());
  expect(gitSyncService.fetchForMerge).not.toHaveBeenCalled();
  expect(gitSyncService.markFetchedSynced).not.toHaveBeenCalled();
});

test('closing an accepted publication panel keeps it closed when local synchronization completes', async () => {
  let finish!: (value: Awaited<ReturnType<typeof gitSyncService.fetchForMerge>>) => void;
  jest.mocked(gitSyncService.fetchForMerge).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Publication is being processed.');
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  expect(screen.queryByRole('button', { name: 'Close modal' })).not.toBeInTheDocument();
  finish({ remoteOid: pending, localOid: pending, temporaryBranch: 'receipt', providerName: 'Rinspace', repositoryLabel: 'a/9', remoteBranch: 'main' });
  await waitFor(() => expect(gitSyncService.markFetchedSynced).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Close modal' })).not.toBeInTheDocument();
});

test('context invalidation releases the activity and prevents a late fetch from merging', async () => {
  let current: typeof context | null = context, invalidate!: () => void;
  const scopedRuntime = { getCurrentContext: () => current, onContextInvalidated: (listener: () => void) => { invalidate = listener; return () => {}; } } as unknown as RinspaceManagedWorkspaceRuntime;
  const released = jest.fn();
  const acquire = jest.spyOn(rinspaceAuthoringActivity, 'acquire').mockReturnValueOnce(released);
  let finish!: (value: Awaited<ReturnType<typeof gitSyncService.fetchForMerge>>) => void;
  jest.mocked(gitSyncService.fetchForMerge).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    render(<RinspacePublishToolbar projectId='workspace' runtime={scopedRuntime} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
    await waitFor(() => expect(gitSyncService.fetchForMerge).toHaveBeenCalled());
    act(() => { current = null; invalidate(); });
    expect(released).toHaveBeenCalled();
    finish({ remoteOid: pending, localOid: pending, temporaryBranch: 'receipt', providerName: 'Rinspace', repositoryLabel: 'a/9', remoteBranch: 'main' });
    await waitFor(() => expect(gitSyncService.discardFetched).toHaveBeenCalled());
    expect(gitService.mergeBranch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Close modal' })).not.toBeInTheDocument();
  } finally { acquire.mockRestore(); }
});

test('a failed progress read offers a read-only check without repeating publication', async () => {
  let online = false;
  global.fetch = jest.fn(async url => {
    const path = String(url);
    if (path.includes('/publication-progress') && !online) return { ok: false, status: 503 };
    return { ok: true, status: 200, json: async () => path.includes('/projects/') ? { project: {}, ref: 'main' }
      : path.includes('/publication-progress') ? { state: 'published', author: { sourceCommit: pending } }
      : path.includes('/pdf') ? { sourceRevision: `git:${pending}`, sha256: 'c'.repeat(64) }
      : { publicationCommit: pending, publicationPending: false } };
  }) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  const check = await screen.findByRole('button', { name: 'Check publication status' });
  expect(screen.getByText('Publication status is temporarily unavailable. Your manuscript is saved.')).toBeVisible();
  online = true; fireEvent.click(check);
  expect(await screen.findByText('Published', { exact: true })).toBeVisible();
  expect(gitSyncService.push).toHaveBeenCalledTimes(1);
});


test.each(['draft', 'published'] as const)('keeps accepted %s settings while the project projection lags, including close and reopen', async status => {
  mockCatalogProject = { ...mockProject, management: { ...mockProject.management!, publicationStatus: status === 'draft' ? 'published' : 'draft', excerpt: 'Old description' } };
  mockAcceptedProject = { ...mockCatalogProject, management: { ...mockCatalogProject.management!, publicationStatus: status, excerpt: 'Accepted description' } };
  mockResult = { repositoryId: '41', publicationPending: false, pendingCommit: pending, publicationStatus: status };
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText(status === 'draft' ? 'Draft saved' : 'Published');
  await waitFor(() => expect(gitSyncService.markFetchedSynced).toHaveBeenCalled());
  expect(screen.getByText(`${status}:Accepted description`)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByText(`${status}:Accepted description`)).toBeInTheDocument();
});


test('a completed publication cannot start another save while its local receipt is still synchronizing', async () => {
  let finish!: (value: Awaited<ReturnType<typeof gitSyncService.fetchForMerge>>) => void;
  jest.mocked(gitSyncService.fetchForMerge).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  global.fetch = jest.fn(async url => ({ ok: true, status: 200, json: async () => String(url).includes('/projects/') ? { project: {}, ref: 'main' } :
    String(url).endsWith('/pdf') ? { sourceRevision: `git:${pending}`, sha256: 'c'.repeat(64) } :
    String(url).includes('/publication-progress') ? { state: 'published', author: { sourceCommit: pending } } : { publicationCommit: pending } })) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Published', {}, { timeout: 5000 });
  expect(screen.getByRole('button', { name: 'Publish manuscript' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Publish manuscript' }));
  expect(gitSyncService.push).toHaveBeenCalledTimes(1);
  finish({ remoteOid: pending, localOid: pending, temporaryBranch: 'receipt', providerName: 'Rinspace', repositoryLabel: 'a/9', remoteBranch: 'main' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Publish manuscript' })).toBeEnabled());
});


test('switching away clears the prior panel and cancels its late local receipt', async () => {
  let finish!: (value: Awaited<ReturnType<typeof gitSyncService.fetchForMerge>>) => void;
  jest.mocked(gitSyncService.fetchForMerge).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText('Publication is being processed.');
  view.rerender(<RinspacePublishToolbar runtime={runtime} />);
  expect(screen.queryByRole('button', { name: 'Publish', exact: true })).not.toBeInTheDocument();
  view.rerender(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeEnabled();
  expect(screen.queryByText('Publication is being processed.')).not.toBeInTheDocument();
  await act(async () => finish({ remoteOid: pending, localOid: pending, temporaryBranch: 'receipt', providerName: 'Rinspace', repositoryLabel: 'a/9', remoteBranch: 'main' }));
  expect(gitService.mergeBranch).not.toHaveBeenCalled();
  expect(gitSyncService.markFetchedSynced).not.toHaveBeenCalled();
});

test.each(['dirty', 'committed'])('protects %s Git metadata before auto-committing the manuscript', async state => {
  mockCatalogProject = { ...mockProject, management: { ...mockProject.management!, manifestCommit: pending } };
  if (state === 'dirty') jest.mocked(gitService.getChanges).mockResolvedValueOnce([{ path: '/rinspace.yaml', type: 'modified' }] as never);
  else jest.mocked(gitService.compareFile).mockResolvedValueOnce({ path: 'rinspace.yaml' } as never);
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await waitFor(() => expect(mockSavedIntent).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Git') })));
  expect(gitService.commit).not.toHaveBeenCalled();
  expect(gitSyncService.push).not.toHaveBeenCalled();
});

test.each([
  ['publication.pdf_preparing', 'Preparing and verifying the PDF...'],
  ['publication.pdf_retrying', 'PDF compiler temporarily unavailable. Retrying automatically. No need to publish again.'],
  ['publication.pdf_failed', 'PDF generation failed. Your manuscript is saved. Try publishing again.'],
  ['publication.pdf_unavailable', 'PDF compiler temporarily unavailable. Your manuscript is saved. Try publishing again later.'],
])('shows %s only for the current publication and avoids requesting an unavailable PDF', async (code, message) => {
  const reads: string[] = [];
  global.fetch = jest.fn(async (url) => {
    const path = String(url);
    reads.push(path);
    return { ok: true, status: 200, json: async () => path.includes('/projects/') ? { project: {}, ref: 'main' } : {
      state: code === 'publication.pdf_unavailable' ? 'failed' : 'activating', author: { sourceCommit: pending, diagnostics: [{ source: 'publication', code }] },
    } };
  }) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText(message);
  expect(screen.queryByText('Published', { exact: true })).not.toBeInTheDocument();
  expect(reads.some(path => path.endsWith('/pdf'))).toBe(false);
  if (code === 'publication.pdf_failed' || code === 'publication.pdf_unavailable') {
    expect(await screen.findByRole('button', { name: 'Publish manuscript' })).toBeInTheDocument();
  }
});

test('a compiler retry remains visible after reopening and completes only after verifying both outputs', async () => {
  let ready = false;
  global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => {
    const path = String(url);
    if (path.includes('/projects/')) return { project: {}, ref: 'main' };
    if (path.includes('/publication-progress')) return {
      state: ready ? 'published' : 'activating',
      author: { sourceCommit: pending, diagnostics: ready ? [] : [{ source: 'publication', code: 'publication.pdf_retrying' }] },
    };
    if (path.endsWith('/pdf')) return { sourceRevision: `git:${pending}`, sha256: 'c'.repeat(64) };
    return { publicationCommit: pending, publicationPending: false };
  } })) as never;
  render(<RinspacePublishToolbar projectId='workspace' runtime={runtime} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
  fireEvent.click(await screen.findByRole('button', { name: 'Publish manuscript' }));
  await screen.findByText(/Retrying automatically/);
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  expect(await screen.findByText(/Retrying automatically/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Publish manuscript' })).not.toBeInTheDocument();
  ready = true;
  await screen.findByText('Published', {}, { timeout: 5000 });
});

test('a lost reply can only reconcile the exact managed book title change', () => {
  const before = '\\title{Untitled Book}\r\n\\begin{document}\r\nText';
  const after = '\\title{A\\&B} % rinspace:book-title\r\n\\begin{document}\r\nText';
  expect(isTemplateBookTitleChange(before, after, '', 'A&B')).toBe(true);
  expect(isTemplateBookTitleChange(after, after.replace('A\\&B', 'New'), 'A&B', 'New')).toBe(true);
  expect(isTemplateBookTitleChange(before, after + 'edit', '', 'A&B')).toBe(false);
  expect(isTemplateBookTitleChange(before, after, '', 'Other')).toBe(false);
  expect(isTemplateBookTitleChange(before.replace('Untitled Book', 'Author'), after, 'Author', 'A&B')).toBe(false);
});
