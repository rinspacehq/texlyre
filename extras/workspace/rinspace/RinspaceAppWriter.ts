// SPDX-License-Identifier: AGPL-3.0-or-later
import { appLaunch } from './RinspaceAppEntry';
import { editorDraftService } from '@/services/EditorDraftService';
import { saveProjectEditorDrafts } from '@/services/EditorFileSaveService';
import { fileStoreService } from '@/services/FileStoreService';
import { gitService } from '@/services/GitService';
import { gitSyncService } from '@/services/GitSyncService';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import { rinspaceAuthoringActivity } from './RinspaceAuthoringActivity';
import { loadRinspaceSession } from './RinspaceSession';
import { catalogProject, type ProjectWire } from './RinspaceProjectCatalog';

const bridge = 'rinspace.app.writer.v1';
type Transport = { postMessage(data: string): void };
type Options = {
  project: WorkspaceCatalogProject;
  projectId: string;
  actor: string;
  remoteHead?: string;
  active: () => boolean;
  busy: () => boolean;
  user: Parameters<typeof gitService.commit>[2];
  secrets: Parameters<typeof gitSyncService.push>[1];
};
type State = 'synced' | 'local' | 'failed' | 'busy';

export function appWriterChannel(location: Location, project: WorkspaceCatalogProject) {
  const page = appLaunch(location, project.repositoryLabel);
  if (!page || project.defaultRef !== 'main' || project.access !== 'owner' ||
    page.repository !== project.management?.contentId ||
    project.contentType !== (page.owner === 'b' ? 'book' : 'article')) return;
  return page;
}

function privateDraft(project: WorkspaceCatalogProject) {
  return project.private && project.access === 'owner' && project.management?.publicationStatus === 'draft' &&
    project.management.sourceVisibility === 'private';
}

// A local checkpoint is always first. Never turn a return gesture into a
// publication, push an unrelated local commit, or synchronize a changed manifest.
export async function saveForApp(options: Options, leaving: boolean): Promise<State> {
  const { project, projectId, active, actor, busy } = options;
  const current = () => active() && fileStoreService.getCurrentProjectId() === projectId;
  const clean = () => current() && !editorDraftService.listDirty(projectId).length;
  if (!current()) return 'failed';
  if (busy()) return 'busy';
  let release: (() => void) | undefined;
  let persisted = false;
  try {
    try { release = rinspaceAuthoringActivity.acquire(projectId); } catch { return 'busy'; }
    await saveProjectEditorDrafts(projectId);
    if (!clean()) return 'failed';
    persisted = true;
    if (!leaving) return 'local';
    const head = await gitService.getHeadOid(projectId);
    const config = await gitSyncService.loadConfig(projectId);
    if (!head || !config?.managed || config.providerId !== 'rinspace-gitea-session' || config.repositoryId !== project.repositoryLabel ||
      config.readOnly || config.branch !== 'main' || !config.syncBase) return 'local';
    const changes = await gitService.getChanges(projectId);
    const key = 'rinspace:app:pending:' + projectId;
    const pending: string[] = head === config.syncBase.localOid ? [] : JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(pending) || pending.length > 200 || (head !== config.syncBase.localOid && pending.at(-1) !== head)) return 'local';
    const unchanged = head === config.syncBase.localOid && !changes.length;
    if ((!unchanged && !privateDraft(project)) || changes.some(change => change.path.replace(/^\//, '') === 'rinspace.yaml')) return 'local';
    const signal = AbortSignal.timeout(8000);
    const session = await loadRinspaceSession(globalThis.fetch, signal);
    if (!clean() || actor !== session.user.id) return 'failed';
    const response = await fetch('/rinspace/api/editor/v1/projects/' + project.repositoryLabel + '?ref=main', {
      signal, credentials: 'include', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) return 'local';
    const wire = await response.json() as { project: ProjectWire; ref: string; remoteHead: string };
    const latest = catalogProject(wire.project);
    if (!latest || latest.access !== 'owner' || latest.id !== project.id ||
      latest.repositoryLabel !== project.repositoryLabel || latest.management?.contentId !== project.management?.contentId ||
      wire.ref !== 'main' || wire.remoteHead !== config.syncBase.remoteOid) return 'local';
    if (!clean() || busy()) return 'failed';
    if (unchanged) return (await gitService.getChanges(projectId)).length ||
      await gitService.getHeadOid(projectId) !== head || !clean() ? 'failed' : 'synced';
    if (!privateDraft(latest) || !wire.project.permissions.push) return 'local';
    const saved = changes.length ? await gitService.commit(projectId, 'Save private draft', options.user,
      async path => {
        if (!clean() || path.replace(/^\//, '') === 'rinspace.yaml') throw new Error('Draft changed');
      }, { head, branch: 'main', paths: changes.map(change => change.path), active: clean }) : head;
    if (changes.length) pending.push(saved);
    localStorage.setItem(key, JSON.stringify(pending));
    if (!clean() || await gitService.getHeadOid(projectId) !== saved) return 'failed';
    const preview = await gitSyncService.preparePush(projectId, options.secrets);
    if (preview.repositoryId !== config.repositoryId || preview.remoteHead !== wire.remoteHead ||
      preview.localHead !== saved || preview.remoteBranch !== 'main' || preview.localBranch !== 'main' ||
      preview.commits.length !== pending.length || preview.commits.some(commit => !pending.includes(commit.oid)) || !clean()) return 'local';
    const result = await gitSyncService.push(projectId, options.secrets, preview);
    if (!clean() || (await gitService.getChanges(projectId)).length ||
      result.canonicalOid !== await gitService.getHeadOid(projectId) ||
      (await gitSyncService.loadConfig(projectId))?.syncBase?.localOid !== result.canonicalOid) return 'failed';
    localStorage.removeItem(key);
    return 'synced';
  } catch {
    return persisted && clean() ? 'local' : 'failed';
  } finally { release?.(); }
}

export function connectAppWriter(options: Options) {
  const transport = (window as Window & { ReactNativeWebView?: Transport }).ReactNativeWebView;
  const page = appWriterChannel(window.location, options.project);
  if (!transport || !page || window !== window.top) return;
  let connected = true;
  const post = (type: string, value: object = {}) => {
    if (connected) transport.postMessage(JSON.stringify({ bridge, ...page, actor: options.actor, type, ...value }));
  };
  const bound = () => connected && options.active() &&
    appWriterChannel(window.location, options.project)?.channel === page.channel;
  // Serialize background checkpoints with explicit exits.
  let queue = Promise.resolve();
  let last = 0;
  const save = (request: number, leaving: boolean) => {
    queue = queue.then(async () => {
      if (!bound()) return post('invalid');
      const state = await saveForApp({ ...options, active: bound }, leaving);
      if (!bound()) return post('invalid');
      post('saved', { request, state });
    }).catch(() => post('saved', { request, state: 'failed' }));
  };
  const command = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail?.channel !== page.channel || !Number.isSafeInteger(detail.request) ||
      detail.request <= last || typeof detail.leaving !== 'boolean') return;
    last = detail.request;
    save(detail.request, detail.leaving);
  };
  const background = () => { if (document.visibilityState === 'hidden') save(0, false); };
  document.documentElement.dataset.appWriter = 'true';
  window.addEventListener(bridge, command);
  document.addEventListener('visibilitychange', background);
  const unsubscribe = editorDraftService.subscribe(change => {
    if (change.projectId === options.projectId && change.dirty && bound()) post('editing');
  });
  post('ready');
  if (options.remoteHead) void gitSyncService.loadConfig(options.projectId).then(config => {
    if (bound() && config?.syncBase && config.syncBase.remoteOid !== options.remoteHead) post('diverged');
  }).catch(() => { /* Exit performs a fresh comparison. */ });
  return {
    invalid: () => post('invalid'),
    published: () => { if (bound()) post('published'); },
    dispose: () => {
      connected = false;
      unsubscribe();
      delete document.documentElement.dataset.appWriter;
      window.removeEventListener(bridge, command);
      document.removeEventListener('visibilitychange', background);
    },
  };
}
