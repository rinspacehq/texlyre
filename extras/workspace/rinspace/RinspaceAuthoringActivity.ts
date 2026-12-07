// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';

/** Serialize explicit Lin tasks and publishing, without blocking human drafts. */
export class RinspaceAuthoringActivity {
  private readonly active = new Map<string, symbol>();
  acquire(projectId: string): () => void {
    if (this.active.has(projectId)) throw new Error(t('Wait for the current Lin task or publication to finish.'));
    const token = Symbol(projectId);
    this.active.set(projectId, token);
    return () => { if (this.active.get(projectId) === token) this.active.delete(projectId); };
  }
}
export const rinspaceAuthoringActivity = new RinspaceAuthoringActivity();
