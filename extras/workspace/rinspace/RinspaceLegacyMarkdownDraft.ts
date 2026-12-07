// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';
import { openDB } from 'idb';
import { fileStoreService } from '@/services/FileStoreService';
import { editorDraftService } from '@/services/EditorDraftService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import { loadRinspaceSession } from './RinspaceSession';
import { markdownFileText, readMarkdownBook } from '../../viewers/milkdown/MarkdownBookFiles';
import { authService } from '@/services/AuthService';

export interface LegacyMarkdownDraft {
	version: 1; key: string; kind: 'blog-markdown' | 'markdown-book-section';
	markdown: string; title: string; savedAt: number; editSlug?: string; bookId?: string; sectionId?: string;
	repositoryFiles?: {path: string; mediaType: string; sha256: string; content: string; delete?: boolean}[];
}

export function legacyDraftBelongs(value: unknown, actor: string, project: WorkspaceCatalogProject): value is LegacyMarkdownDraft {
	if (!value || typeof value !== 'object') return false;
	const draft = value as LegacyMarkdownDraft;
	if (draft.version !== 1 || typeof draft.key !== 'string' || !draft.key.startsWith(`${actor}:milkdown:`) ||
		typeof draft.markdown !== 'string' || draft.markdown.length > 20 * 1024 * 1024 ||
		typeof draft.title !== 'string' || !Number.isFinite(draft.savedAt)) return false;
	const management = project.management;
	if (!management || management.sourceFormat !== 'markdown') return false;
	if (draft.kind === 'markdown-book-section') return project.contentType === 'book' && draft.bookId === management.contentId;
	return project.contentType !== 'book' && draft.kind === 'blog-markdown' && (
		[management.contentId, management.slug].includes(draft.editSlug ?? '') ||
		!draft.editSlug && new URLSearchParams(location.search).get('legacyDraftRef') === 'new');
}

export async function loadLegacyMarkdownDrafts(actor: string, project: WorkspaceCatalogProject, signal: AbortSignal): Promise<LegacyMarkdownDraft[]> {
	const candidates: unknown[] = [];
	try {
		const names = indexedDB.databases ? await indexedDB.databases() : null;
		if (!names || names.some(value => value.name === 'rinspace-milkdown-autosave')) {
			const db = await openDB('rinspace-milkdown-autosave', 1, { upgrade: (_db, _old, _next, tx) => tx.abort() });
			try { if (db.objectStoreNames.contains('drafts')) candidates.push(...await db.getAll('drafts')); }
			finally { db.close(); }
		}
	} catch { /* Missing legacy storage is normal. Never create or modify it. */ }
	for (let index = 0; index < localStorage.length; index++) {
		const key = localStorage.key(index)!;
		if (!key.startsWith('rinspace:milkdown-autosave:')) continue;
		try { candidates.push(JSON.parse(localStorage.getItem(key)!)); } catch { /* Invalid recovery entry. */ }
	}
	const section = new URLSearchParams(location.search).get('legacySection');
	const refs = project.contentType === 'book' ? (section ? [`${project.management!.contentId}:${section}`] : []) : [project.management!.contentId, project.management!.slug,
		...(new URLSearchParams(location.search).get('legacyDraftRef') === 'new' ? ['new'] : [])];
	const session = await loadRinspaceSession(globalThis.fetch, signal);
	if (session.user.id !== actor) return [];
	for (const ref of refs) {
		const key = `${actor}:milkdown:${project.contentType === 'book' ? 'markdown-book-section' : 'blog-markdown'}:${ref}`;
		try {
			const response = await fetch(`/rinspace/api/rin-writer/draft?key=${encodeURIComponent(key)}`, { credentials: 'include', cache: 'no-store', signal });
			if (response.ok && response.status !== 204) candidates.push((await response.json() as {draft?: unknown}).draft);
		} catch (error) { if (signal.aborted) throw error; }
	}
	const latest = new Map<string, LegacyMarkdownDraft>();
	for (const draft of candidates.filter(value => legacyDraftBelongs(value, actor, project))) {
		if (!latest.has(draft.key) || latest.get(draft.key)!.savedAt < draft.savedAt) latest.set(draft.key, draft);
	}
	return [...latest.values()].sort((left, right) => right.savedAt - left.savedAt);
}

export async function legacyDraftTarget(projectId: string, project: WorkspaceCatalogProject, draft: LegacyMarkdownDraft, flush = false) {
	if (fileStoreService.getCurrentProjectId() !== projectId) throw new Error(t('Workspace changed'));
	let path: string;
	if (draft.kind === 'markdown-book-section') {
		const book = await readMarkdownBook();
		path = '';
		for (const chapter of book.catalog.chapters) {
			const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(chapter.path)))].map(value => value.toString(16).padStart(2, '0')).join('');
			if (chapter.path === draft.sectionId || `rin-md-${digest.slice(0, 24)}` === draft.sectionId) path = chapter.path;
		}
		if (!path) throw new Error(t('The chapter path could not be matched. The original draft is retained.'));
	} else {
		const local = await authService.getProjectById(projectId);
		if (project.management?.sourceFormat !== 'markdown' || local?.managedBuild?.status !== 'valid') throw new Error(t('Markdown project is unavailable'));
		path = local.managedBuild.entry;
	}
	const file = await fileStoreService.getFileByPath(`/${path.replace(/^\//, '')}`, false);
	if (!file || file.type !== 'file') throw new Error(t('The manuscript file is unavailable'));
	const identity = { projectId, fileId: file.id };
	if (flush) hostFileEditorService.flush(projectId, file.id);
	const content = hostFileEditorService.read(projectId, file.id) ?? editorDraftService.peek(identity)?.document.toString() ?? markdownFileText(file);
	return { file, content };
}
