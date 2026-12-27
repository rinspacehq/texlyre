// SPDX-License-Identifier: AGPL-3.0-or-later
export async function sha256(value: string | ArrayBuffer | Uint8Array): Promise<string> {
	const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Keep digests only. Even if two edits came from this task, a manual
// change between them makes the entire path ineligible for automatic commit.
export class AgentCommitScope {
	private readonly writes = new Map<string, { before: string | null; after: string | null } | false>();

	record = (path: string, before: string | null, after: string | null) => {
		const prior = this.writes.get(path);
		this.writes.set(path, prior === false || (prior && prior.after !== before)
			? false : { before: prior ? prior.before : before, after });
	};

	verify = async (path: string, left: Uint8Array | null, right: Uint8Array | null) => {
		const write = this.writes.get(path);
		if (!write || write.before !== (left ? await sha256(left) : null) ||
			write.after !== (right ? await sha256(right) : null)) {
			throw new Error('项目含有本次任务之外的修改，请在 Git 面板核对并提交。');
		}
	};

	snapshot() {
		const frozen = new AgentCommitScope();
		for (const [path, change] of this.writes) frozen.writes.set(path, change);
		return frozen;
	}

	get size() { return this.writes.size; }

	clear() { this.writes.clear(); }
}
