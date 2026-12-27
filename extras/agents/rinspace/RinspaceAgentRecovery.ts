// SPDX-License-Identifier: AGPL-3.0-or-later
import { isRinspaceAgentToolName } from './RinspaceAgentProtocol';

// An interrupted approval remains a notice, never an executable grant.
// Keep the run pointer independently of the mutable conversation snapshot.
export type PendingCheck = { run: string; bill?: true; approval?: string };
export class RecoveryJournal {
	private readonly key: string;
	private pending = new Map<string, PendingCheck>();
	constructor(scope: string) {
		this.key = scope + ':pending-checks';
		try {
			const data = JSON.parse(sessionStorage.getItem(this.key) || '[]');
			if (!Array.isArray(data)) return;
			for (const check of data) {
				if (typeof check?.run !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(check.run)) continue;
				const approval = isRinspaceAgentToolName(check.approval) ? check.approval : undefined;
				if (approval || check.bill === true)
					this.pending.set(check.run, {run:check.run, approval, bill:check.bill === true ? true : undefined});
			}
		} catch { /* Keep server recovery available without browser storage. */ }
	}
	list() { return [...this.pending.values()]; }
	note(run: string, update: Partial<Omit<PendingCheck, 'run'>>) {
		const value = { ...this.pending.get(run), ...update, run };
		if (value.bill || value.approval) this.pending.set(run, value);
		else this.pending.delete(run);
		try {
			if (this.pending.size) sessionStorage.setItem(this.key, JSON.stringify(this.list()));
			else sessionStorage.removeItem(this.key);
		} catch { /* The live controller still owns the approval. */ }
		return this.list();
	}
}
