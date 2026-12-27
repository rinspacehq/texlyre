// SPDX-License-Identifier: AGPL-3.0-or-later
import type { WorkspaceBinding } from '@/workspace/contracts';
import { pathIsPrivate } from './RinspaceAgentFiles';

export type Comment = { id: number; path: string; line: number; reviewer: string; body: string; sha: string; stale: boolean };
export type Pull = {
	schema: string; repositoryId: number; name: string; number: number; title: string;
	head: string; headOid: string; base: string; baseOid: string; open: boolean; sameRepository: boolean;
	mergeable: boolean; checks: string; total: number; comments: Comment[]; partial: boolean;
};
export const reviewBase = (binding: WorkspaceBinding) => {
	const name = binding.repositoryFullName;
	if (!name || !/^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*$/i.test(name)) return;
	return '/repos/' + name;
};

export async function reviewRequest(binding: WorkspaceBinding, number: number, signal: AbortSignal) {
	if (!reviewBase(binding) || !Number.isSafeInteger(number) || number <= 0) throw new Error('无效的合并请求。');
	const response = await fetch('/rinspace/api/editor/v1/projects/' + binding.repositoryFullName + '/reviews/' + number, {
		method: 'GET', credentials: 'include', signal, cache: 'no-store', redirect: 'error',
	});
	if (!response.ok) throw new Error('无法读取审查记录。');
	return verifyReview(await response.json(),binding,number);
}

export function verifyReview(result:Pull, binding:WorkspaceBinding, number:number) {
	const oid = binding.objectFormat === 'sha256' ? /^[a-f0-9]{64}$/ : /^[a-f0-9]{40}$/;
	if (!result || result.schema !== 'rinspace-editor-review/v1' || result.name !== binding.repositoryFullName ||
		String(result.repositoryId) !== binding.repositoryId || result.number !== number ||
		!oid.test(result.headOid) || !oid.test(result.baseOid) || !Array.isArray(result.comments) ||
		result.comments.length > 64 || result.comments.some(c => !c || !Number.isSafeInteger(c.id) || c.id <= 0 ||
			typeof c.body !== 'string' || typeof c.path !== 'string' || !Number.isSafeInteger(c.line) ||
			typeof c.reviewer !== 'string' || typeof c.sha !== 'string') ||
		![result.title, result.head, result.base, result.checks].every(v => typeof v === 'string') ||
		![result.mergeable, result.open, result.partial, result.sameRepository].every(v => typeof v === 'boolean') ||
		!Number.isSafeInteger(result.total)) throw new Error('审查身份不符。');
	return result;
}

export function matchesReview(pr: Pull, comment: Comment, binding: WorkspaceBinding) {
	return pr.open && pr.sameRepository && String(pr.repositoryId) === binding.repositoryId && pr.name === binding.repositoryFullName &&
		pr.head !== pr.base && 'refs/heads/' + pr.head === binding.ref && pr.headOid === binding.baseCommit &&
		comment.stale === false && comment.sha === pr.headOid && comment.line > 0 && comment.line <= 1000000 &&
		!comment.path.split('/').some(part => !part || part.startsWith('.') || /[\\\0\r\n]/.test(part)) &&
		!pathIsPrivate(comment.path);
}

export function threeWayAt(base: string | undefined, incoming: string, local: string, line: number) {
	const near = (body: string) => body.split('\n').slice(Math.max(0, line - 3), line + 2).join('\n').slice(0, 1024);
	const anchor = incoming.split('\n')[line - 1];
	return { base: base === undefined ? '本地无目标版本' : near(base), incoming: near(incoming), local: near(local),
		safe: incoming === local && Boolean(anchor?.trim()) };
}
