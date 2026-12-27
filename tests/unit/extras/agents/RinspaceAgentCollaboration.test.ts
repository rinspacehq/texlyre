// SPDX-License-Identifier: AGPL-3.0-or-later
import { matchesReview, reviewRequest, threeWayAt, type Pull } from '@extras/agents/rinspace/RinspaceAgentCollaboration';
import type { WorkspaceBinding } from '@src/workspace/contracts';

jest.mock('@src/utils/fileUtils', () => ({ isBinaryFile: () => false, isTemporaryFile: () => false }));
const head = 'a'.repeat(40);
const binding: WorkspaceBinding = { baseCommit: head, repositoryId: '7', repositoryFullName: 'b/7',
	ref: 'refs/heads/feature', workspaceId: 'p', generation: 1, branchBindingId: 'br', objectFormat: 'sha1' };
const comment = { id: 5, path: 'a.md', line: 2, reviewer: 'w', body: '外部意见', sha: head, stale: false };
const pr: Pull = { schema: 'rinspace-editor-review/v1', repositoryId: 7, name: 'b/7', number: 2, title: '修复',
	head: 'feature', base: 'main', headOid: head, baseOid: 'b'.repeat(40), sameRepository: true,
	open: true, mergeable: true, checks: 'success', total: 1, partial: false, comments: [comment] };

test('only the exact source branch and current, open, non-resolved lines may become a draft', () => {
	expect(matchesReview(pr, comment, binding)).toBe(true);
	for (const delta of [{ stale: true }, { line: 0 }, { sha: pr.baseOid }, { path: '../x' }, { path: '.git/config' }])
		expect(matchesReview(pr, { ...comment, ...delta }, binding)).toBe(false);
	for (const delta of [{ open: false }, { head: 'other' }, { sameRepository: false }, { headOid: pr.baseOid }, { repositoryId: 5 }])
		expect(matchesReview({ ...pr, ...delta }, comment, binding)).toBe(false);
	expect(threeWayAt('a', 'a\nb', 'a\nc', 2)).toMatchObject({ safe: false, base: 'a', local: 'a\nc' });
	expect(threeWayAt(undefined, 'a\nb', 'a\nb', 2).safe).toBe(true);
	expect(threeWayAt(undefined, 'a\nb', 'a\nb', 3).safe).toBe(false);
});

test('GET only, refuses cross-project or unexpected schema', async () => {
	const request = jest.fn(async () => ({ ok: true, json: async () => pr }));
	const saved = global.fetch;
	try {
		Object.assign(global, { fetch: request });
		const signal = new AbortController().signal;
		await expect(reviewRequest(binding, 2, signal)).resolves.toEqual(pr);
		expect(request).toHaveBeenCalledWith('/rinspace/api/editor/v1/projects/b/7/reviews/2',
			expect.objectContaining({ method: 'GET', redirect: 'error', signal }));
		await expect(reviewRequest({ ...binding, repositoryId: '8' }, 2, signal)).rejects.toThrow();
		await expect(reviewRequest(binding, 3, signal)).rejects.toThrow();
		await expect(reviewRequest({ ...binding, repositoryFullName: '../x' }, 2, signal)).rejects.toThrow();
		expect(request).toHaveBeenCalledTimes(3);
	} finally { global.fetch = saved; }
});
