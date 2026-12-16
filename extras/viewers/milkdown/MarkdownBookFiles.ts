// SPDX-License-Identifier: AGPL-3.0-or-later
import { load } from 'js-yaml';
import { nanoid } from 'nanoid';
import { t } from '@/i18n';
import { fileStoreService } from '@/services/FileStoreService';
import { editorDraftService } from '@/services/EditorDraftService';
import { saveProjectEditorDrafts } from '@/services/EditorFileSaveService';
import type { FileNode } from '@/types/files';
import { parseMarkdownBookCatalog, serializeMarkdownBookCatalog, validateChapterPath, type MarkdownBookCatalog } from './MarkdownBookCatalog';

export const markdownFileText = (file: FileNode): string => {
	if (typeof file.content === 'string') return file.content;
	if (file.content instanceof ArrayBuffer) return new TextDecoder('utf-8', { fatal: true }).decode(file.content);
	throw new Error(t('Chapter is unavailable'));
};

export interface MarkdownBookSnapshot { displayTitle?: string; file: FileNode; source: string; catalog: MarkdownBookCatalog; files: FileNode[] }

export async function readMarkdownBook(): Promise<MarkdownBookSnapshot> {
	const file = await fileStoreService.getFileByPath('/main.md', false);
	if (!file || file.type !== 'file' || file.isDeleted) throw new Error(t('Book catalog is unavailable'));
	const metadata = await fileStoreService.getAllFiles(false, false, false);
	const source = markdownFileText(file);
	const catalog = parseMarkdownBookCatalog(source,
		new Set(metadata.filter(value => value.type === 'file' && !value.isDeleted).map(value => value.path.replace(/^\//, ''))));
	const paths = new Set(catalog.chapters.map(value => `/${value.path}`));
	const ids = metadata.filter(value => paths.has(value.path)).map(value => value.id);
	const chapters = await fileStoreService.getFilesByIds(ids);
	const files = [...metadata.filter(value => !paths.has(value.path)), ...chapters];
	// Keep the legacy catalog intact when reordering chapters. Reading the
	// display title must never copy manifest metadata into main.md.
	let displayTitle = catalog.title;
	const manifest = await fileStoreService.getFileByPath('/rinspace.yaml', false);
	if (manifest?.type === 'file' && !manifest.isDeleted) {
		try {
			const parsed = load(markdownFileText(manifest)) as { title?: unknown } | null;
			if (typeof parsed?.title === 'string' && parsed.title.trim()) displayTitle = parsed.title.trim();
		} catch { /* Manifest validation reports syntax errors separately. */ }
	}
	return { file, source, files, catalog, displayTitle };
}

function assertProject(projectId: string) {
	if (fileStoreService.getCurrentProjectId() !== projectId) throw new Error(t('The file was not saved in browser storage'));
}

export async function writeMarkdownBookCatalog(projectId: string, snapshot: MarkdownBookSnapshot, catalog: MarkdownBookCatalog): Promise<void> {
	assertProject(projectId);
	const source = serializeMarkdownBookCatalog(catalog);
	const result = await fileStoreService.updateFileContentIfUnchanged(snapshot.file.id, snapshot.source, source);
	if (result.status !== 'updated') throw new Error(t('The book changed. Your files have been retained. Reload its catalog.'));
	editorDraftService.open({ projectId, fileId: snapshot.file.id }, source, false);
}

export async function changeMarkdownBook(projectId: string, change: (catalog: MarkdownBookCatalog) => MarkdownBookCatalog): Promise<void> {
	await saveProjectEditorDrafts(projectId);
	assertProject(projectId);
	const snapshot = await readMarkdownBook();
	await writeMarkdownBookCatalog(projectId, snapshot, change(snapshot.catalog));
}

export async function addMarkdownChapter(projectId: string, path: string, title: string): Promise<void> {
	validateChapterPath(path);
	if (!title.trim() || /[\r\n]/.test(title)) throw new Error(t('Chapter title is required'));
	await saveProjectEditorDrafts(projectId);
	assertProject(projectId);
	const snapshot = await readMarkdownBook();
	const content = `# ${title.trim()}\n\n`;
	const result = await fileStoreService.createTextFileIfAbsent({
		id: nanoid(), name: path.split('/').pop()!, path: `/${path}`, type: 'file',
		content, isBinary: false, mimeType: 'text/markdown', size: new TextEncoder().encode(content).byteLength, lastModified: Date.now(),
	});
	if (result.status !== 'created') throw new Error(t('A file already exists at this path'));
	try {
		await writeMarkdownBookCatalog(projectId, snapshot, { ...snapshot.catalog, chapters: [...snapshot.catalog.chapters, { path, level: 1 }] });
	} catch (error) {
		assertProject(projectId);
		await fileStoreService.deleteTextFileIfUnchanged(result.file.id, `/${path}`, content);
		throw error;
	}
}

// Only the first nonblank line can name the chapter. Later H1s may be
// inside literal code examples and must never be changed by a rename.
const leadingHeading = /^((?:[ \t]*\r?\n)*)# ([^\r\n]+)(?=\r?\n|$)/;
export function markdownChapterTitle(source: string, path: string): string {
	return leadingHeading.exec(source)?.[2].trim() || path.split('/').pop()!.replace(/\.md$/, '');
}

export function withChapterTitle(source: string, title: string): string {
	if (leadingHeading.test(source)) return source.replace(leadingHeading, (_, prefix) => prefix + '# ' + title.trim());
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	return '# ' + title.trim() + eol + eol + source;
}

export async function renameMarkdownChapter(projectId: string, oldPath: string, path: string, title: string): Promise<void> {
	validateChapterPath(path);
	if (!title.trim() || /[\r\n]/.test(title)) throw new Error(t('Chapter title is required'));
	// A filename rename retains chapter-relative assets. Moving across folders
	// also needs a Markdown link rewrite and is not silently treated as rename.
	if (oldPath.split('/').slice(0, -1).join('/') !== path.split('/').slice(0, -1).join('/'))
		throw new Error(t('Keep the chapter in its current folder when renaming it.'));
	await saveProjectEditorDrafts(projectId);
	assertProject(projectId);
	const snapshot = await readMarkdownBook();
	const file = snapshot.files.find(value => value.path === `/${oldPath}`);
	if (!file || !snapshot.catalog.chapters.some(value => value.path === oldPath)) throw new Error(t('Chapter is unavailable'));
	const source = markdownFileText(file);
	const content = withChapterTitle(source, title);
	if (path !== oldPath) {
		const moved = await fileStoreService.moveTextFileIfUnchanged(file.id, file.path, source, `/${path}`);
		if (moved.status !== 'updated') throw new Error(t('The book changed. Your files have been retained. Reload its catalog.'));
	}
	try {
		if (content !== source) {
			const updated = await fileStoreService.updateFileContentIfUnchanged(file.id, source, content);
			if (updated.status !== 'updated') throw new Error(t('The book changed. Your files have been retained. Reload its catalog.'));
		}
		await writeMarkdownBookCatalog(projectId, snapshot, { ...snapshot.catalog, chapters: snapshot.catalog.chapters.map(value => value.path === oldPath ? { ...value, path } : value) });
		editorDraftService.open({ projectId, fileId: file.id }, content, false);
	} catch (error) {
		assertProject(projectId);
		if (path !== oldPath) await fileStoreService.moveTextFileIfUnchanged(file.id, `/${path}`, content, `/${oldPath}`);
		throw error;
	}
}

export async function removeMarkdownChapter(projectId: string, path: string): Promise<void> {
	await saveProjectEditorDrafts(projectId);
	assertProject(projectId);
	const snapshot = await readMarkdownBook();
	const index = snapshot.catalog.chapters.findIndex(value => value.path === path);
	const file = snapshot.files.find(value => value.path === `/${path}`);
	if (index < 0 || !file) throw new Error(t('Chapter is unavailable'));
	const level = snapshot.catalog.chapters[index].level;
	let end = index + 1;
	while (end < snapshot.catalog.chapters.length && snapshot.catalog.chapters[end].level > level) end++;
	const catalog = { ...snapshot.catalog, chapters: snapshot.catalog.chapters.filter((_value, offset) => offset !== index).map((value, offset) =>
		offset >= index && offset < end - 1 ? { ...value, level: value.level - 1 } : value) };
	const next = serializeMarkdownBookCatalog(catalog); // Reject deleting the last chapter before touching files.
	await writeMarkdownBookCatalog(projectId, snapshot, catalog);
	const result = await fileStoreService.deleteTextFileIfUnchanged(file.id, file.path, markdownFileText(file));
	if (result.status !== 'updated') {
		await fileStoreService.updateFileContentIfUnchanged(snapshot.file.id, next, snapshot.source);
		throw new Error(t('The book changed. Your files have been retained. Reload its catalog.'));
	}
	editorDraftService.discard({ projectId, fileId: file.id });
}
