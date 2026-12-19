// SPDX-License-Identifier: AGPL-3.0-or-later
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import { catalogProject, type ProjectWire } from './RinspaceProjectCatalog';
import { loadRinspaceSession, RinspaceSignInRequiredError, type RinspaceNativeSession } from './RinspaceSession';
import { RinspaceRequestError, updateProject, type ProjectManagementIntent, type ProjectManagementResult } from './RinspaceProjectCreation';

export interface PublicationProgress {
	state: string;
	author?: { sourceCommit?: string; diagnostics?: { code: string; source?: string }[] };
	run?: { stage?: string; elapsedSeconds?: number };
	failure?: { message?: string };
}

export class PublicationUnconfirmedError extends Error {
	constructor(cause: unknown) {
		super('Publication result is not confirmed. Your manuscript is saved. Check its status before submitting again.', { cause });
	}
}

function waitForProjection(delay: number, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const abort = () => { clearTimeout(timer); reject(signal.reason); };
		const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
		signal.addEventListener('abort', abort, { once: true });
	});
}

/** Bound safe reads; an uncertain write is never repeated here. */
export async function publicationRead(path: string, signal: AbortSignal): Promise<Pick<Response, 'ok' | 'status' | 'json'>> {
	signal.throwIfAborted();
	const controller = new AbortController();
	const abort = () => controller.abort(signal.reason);
	if (signal.aborted) abort();
	else signal.addEventListener('abort', abort, { once: true });
	const timer = setTimeout(() => controller.abort(new Error('Publication status request timed out')), 15_000);
	try {
		const response = await fetch(path, { credentials: 'include', cache: 'no-store', signal: controller.signal });
		// Fetch resolves at headers. Keep the deadline and cancellation relay
		// through JSON consumption, then expose the buffered status response.
		const value: unknown = response.ok && response.status !== 204 ? await response.json() : undefined;
		return { ok: response.ok, status: response.status, json: async () => value };
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', abort);
		controller.abort();
	}
}

export async function publicationIsActive(project: WorkspaceCatalogProject, commit: string, status: 'draft' | 'published', signal: AbortSignal): Promise<boolean> {
	if (!project.management || !/^[0-9a-f]{40,64}$/.test(commit)) return false;
	const kind = project.contentType === 'book' ? 'book' : 'article';
	const [content, pdf] = await Promise.all([
		publicationRead(`/api/content/${encodeURIComponent(project.management.slug)}`, signal),
		status === 'draft' ? Promise.resolve(null) : publicationRead(`/api/publications/${kind}/${project.management.contentId}/pdf`, signal),
	]);
	if (!content.ok || content.status === 204 || pdf && (!pdf.ok || pdf.status === 204)) return false;
	const detail = await content.json() as { publicationCommit?: string; publicationPending?: boolean };
	const edition = pdf ? await pdf.json() as { sourceRevision?: string; sha256?: string } : null;
	return detail.publicationCommit === commit && !detail.publicationPending &&
		(status === 'draft' || Boolean(edition && edition.sourceRevision === `git:${commit}` && /^[0-9a-f]{64}$/.test(edition.sha256 || '')));
}

export function publicationMatchesIntent(project: WorkspaceCatalogProject, input: ProjectManagementIntent): boolean {
	const management = project.management;
	return Boolean(management && (management.untitled ? '' : project.name) === input.title && management.excerpt === input.excerpt &&
		management.sourceVisibility === input.sourceVisibility && management.publicationStatus === input.publicationStatus &&
		management.coverUrl === input.coverRef &&
		JSON.stringify(management.tags.map(tag => tag.id).sort()) === JSON.stringify([...input.tagIds].sort()));
}

export async function publishManagedProject(options: {
	project: WorkspaceCatalogProject;
	input: ProjectManagementIntent;
	signal: AbortSignal;
	session: RinspaceNativeSession;
	assertCurrent(): void;
	confirmSource(commit: string, signal: AbortSignal): Promise<boolean>;
	inspectOnly?: boolean;
	onReconcile?(): void;
	onReconciled?(project: WorkspaceCatalogProject): void;
	waitForRetry?(delay: number, signal: AbortSignal): Promise<void>;
}): Promise<ProjectManagementResult> {
	const { project, input, signal, session, assertCurrent, confirmSource } = options;
	let authorityInvalid = false;
	const current = async (readSignal = signal) => {
		try { assertCurrent(); } catch (cause) { authorityInvalid = true; throw cause; }
		let value: RinspaceNativeSession;
		try { value = await loadRinspaceSession(globalThis.fetch, readSignal); }
		catch (cause) { if (cause instanceof RinspaceSignInRequiredError) authorityInvalid = true; throw cause; }
		if (value.user.id !== session.user.id || value.currentSession.sid !== session.currentSession.sid ||
			value.user.sessionEpoch !== session.user.sessionEpoch || value.user.identityVersion !== session.user.identityVersion) {
			authorityInvalid = true;
			throw new Error('Rinspace account changed. Reopen project management for the current account.');
		}
		try { assertCurrent(); } catch (cause) { authorityInvalid = true; throw cause; }
	};
	await current();
	if (input.sourceCommit && publicationMatchesIntent(project, input) &&
		await publicationIsActive(project, input.sourceCommit, input.publicationStatus, signal)) {
		await current();
		return { repositoryId: project.id, pendingCommit: input.sourceCommit, publicationPending: false, publicationStatus: input.publicationStatus };
	}
	try {
		if (options.inspectOnly) throw new PublicationUnconfirmedError(undefined);
		let result: ProjectManagementResult;
		try { result = await updateProject(project.id, input, signal, session.user.id); }
		catch (cause) {
			if (!(cause instanceof RinspaceRequestError) || cause.status !== 401) throw cause;
			// Authentication rejected this request before any mutation. Restore
			// only the same parent, then make one fresh-CSRF attempt. Uncertain
			// transport failures still use read-only reconciliation below.
			await current();
			result = await updateProject(project.id, input, signal, session.user.id);
		}
		await current();
		return result;
	} catch (error) {
		// Definite rejections remain errors. A lost reply or server interruption
		// can follow an accepted write, so inspect authoritative state without replay.
		if (authorityInvalid || signal.aborted || error instanceof RinspaceRequestError && error.status < 500 || !input.sourceCommit) throw error;
		options.onReconcile?.();
		const coordinate = project.repositoryLabel.split('/').map(encodeURIComponent).join('/');
		const ref = project.defaultRef || 'main';
		const controller = new AbortController();
		const abort = () => controller.abort(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) abort();
		const timer = setTimeout(() => controller.abort(), 20_000);
		try {
			// Main's author projection can lag the accepted Git presentation.
			// Wait for that projection using bounded reads, never another PUT.
			const delays = [500, 1000, 2000, 4000];
			for (let attempt = 0; attempt <= delays.length; attempt++) {
				try {
					await current(controller.signal);
					const response = await publicationRead(`/rinspace/api/editor/v1/projects/${coordinate}?ref=${encodeURIComponent(ref)}`, controller.signal);
					if (response.ok) {
						const wire = await response.json() as { project: ProjectWire; remoteHead?: string; ref?: string };
						const accepted = catalogProject(wire.project);
						if (accepted && accepted.id === project.id && accepted.access === 'owner' &&
							accepted.management?.contentId === project.management?.contentId && accepted.management?.slug === project.management?.slug &&
							wire.ref === ref && wire.remoteHead && publicationMatchesIntent(accepted, input) && await confirmSource(wire.remoteHead, controller.signal)) {
							await current(controller.signal);
							if (await publicationIsActive(accepted, wire.remoteHead, input.publicationStatus, controller.signal)) {
								await current(controller.signal);
								options.onReconciled?.(accepted);
								return { repositoryId: project.id, pendingCommit: wire.remoteHead, publicationPending: false, publicationStatus: input.publicationStatus };
							}
							const progress = await publicationRead(`/api/content/${encodeURIComponent(accepted.management!.slug)}/publication-progress`, controller.signal);
							if (progress.ok && progress.status !== 204) {
								const state = await progress.json() as PublicationProgress;
								if (state.author?.sourceCommit === wire.remoteHead) {
									await current(controller.signal);
									options.onReconciled?.(accepted);
									return { repositoryId: project.id, pendingCommit: wire.remoteHead, publicationPending: true, publicationStatus: input.publicationStatus };
								}
							}
						}
					}
				} catch (cause) {
					if (authorityInvalid || signal.aborted) throw cause;
					if (controller.signal.aborted) break;
				}
				if (attempt < delays.length) await (options.waitForRetry || waitForProjection)(delays[attempt], controller.signal);
			}
		} catch (cause) {
			if (authorityInvalid || signal.aborted) throw cause;
		} finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
		throw new PublicationUnconfirmedError(error);
	}
}

// A lost reply may follow an atomic manifest + template title update. Match
// the provisioner's escaped command and require every other byte to agree.
export function isTemplateBookTitleChange(before: unknown, after: unknown, previous: string, title: string): boolean {
	if (typeof before !== 'string' || typeof after !== 'string' || !title.trim() || /[\r\n]/.test(title)) return false;
	const escapes: Record<string, string> = {
		'\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
	};
	const command = (value: string) => '\\title{' +
		value.trim().replace(/[\\{}&%$#_~^]/g, char => escapes[char] ?? '\\' + char) + '} % rinspace:book-title';
	if (before.split('\\title{').length !== 2) return false;
	for (const line of before.split('\n')) {
		if (line.includes('\\begin{document}')) break;
		const text = line.trim();
		if (text === '\\title{Untitled Book}' || text === command(previous))
			return before.replace(text, () => command(title)) === after;
	}
	return false;
}
