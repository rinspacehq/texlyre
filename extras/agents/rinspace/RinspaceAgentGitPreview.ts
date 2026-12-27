// SPDX-License-Identifier: AGPL-3.0-or-later
import type { GitPushPreview } from '@/services/GitSyncService';

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

export function isGitPushPreview(value: unknown): value is GitPushPreview {
	if (!isRecord(value) || !Array.isArray(value.commits)) return false;
	if (
		!['providerName', 'repositoryId', 'repositoryLabel', 'localBranch', 'remoteBranch', 'localHead']
			.every((field) => typeof value[field] === 'string') ||
		!(value.remoteHead === null || typeof value.remoteHead === 'string') ||
		value.commits.length > 200
	) {
		return false;
	}
	return value.commits.every(
		(commit) =>
			isRecord(commit) &&
			typeof commit.oid === 'string' &&
			typeof commit.subject === 'string',
	);
}
