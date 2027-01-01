// SPDX-License-Identifier: AGPL-3.0-or-later
import { editorDraftService } from '@/services/EditorDraftService';
import { fileStoreService } from '@/services/FileStoreService';
import { gitFileSystemService } from '@/services/GitFileSystemService';
import { gitService } from '@/services/GitService';
import { gitSyncService } from '@/services/GitSyncService';
import type { GitRemoteConfig } from '@/types/gitRemote';
import { rinspaceAuthoringActivity } from './RinspaceAuthoringActivity';

// Called before mounting an existing mobile workspace. A local edit, pending
// commit or diverged history requires explicit Git review. Never reset a tree.
export async function refreshAppSource(projectId: string, config: GitRemoteConfig, remote: string,
  secrets: Parameters<typeof gitSyncService.fetchForMerge>[1], signal: AbortSignal) {
  const base = config.syncBase;
  if (!base || base.remoteOid === remote || !config.managed || config.providerId !== 'rinspace-gitea-session' ||
    config.branch !== 'main' || config.readOnly) return;
  const current = () => !signal.aborted && projectId === fileStoreService.getCurrentProjectId() &&
    !editorDraftService.listDirty(projectId).length;
  const clean = async () => current() &&
    await gitService.getCurrentBranch(projectId) === 'main' && await gitService.getHeadOid(projectId) === base.localOid &&
    !(await gitService.getChanges(projectId)).length && current();
  if (!await clean()) return;
  const release = rinspaceAuthoringActivity.acquire(projectId);
  try {
    const fetched = await gitSyncService.fetchForMerge(projectId, secrets, signal);
    if (!fetched) return;
    try {
      if (fetched.repositoryLabel !== config.repositoryId || fetched.remoteBranch !== 'main' || fetched.remoteOid !== remote) return;
      const git = await import('isomorphic-git');
      const fs = gitFileSystemService.get(projectId).fs;
      const options = { fs, dir: '/', gitdir: '/.git' };
      if (!await git.isDescendent({ ...options, oid: fetched.localOid, ancestor: base.localOid }) ||
        await git.resolveRef({ ...options, ref: 'refs/heads/' + fetched.temporaryBranch }) !== fetched.localOid ||
        !await clean()) return;
      const result = await gitService.mergeBranch(projectId, fetched.temporaryBranch, null);
      if (result.status !== 'merged' || !result.fastForward || result.oid !== fetched.localOid) return;
      await gitSyncService.markFetchedSynced(projectId, fetched);
    } finally { await gitSyncService.discardFetched(projectId, fetched.temporaryBranch); }
  } finally { release(); }
}
