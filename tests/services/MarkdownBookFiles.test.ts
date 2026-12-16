// SPDX-License-Identifier: AGPL-3.0-or-later
import { deleteDB } from 'idb';
import { fileStoreService } from '@src/services/FileStoreService';
import { quotaService } from '@src/services/QuotaService';
import { editorDraftService } from '@src/services/EditorDraftService';
import { addMarkdownChapter, renameMarkdownChapter, removeMarkdownChapter, readMarkdownBook } from '@extras/viewers/milkdown/MarkdownBookFiles';
import { saveProjectEditorDrafts } from '@src/services/EditorFileSaveService';

jest.mock('@src/services/FileHandlerService', () => ({ fileHandlerService: {
	mirrorFiles: jest.fn(async () => ({ entries: [{ reason: 'not-linked' }] })),
	removeFromDisk: jest.fn(async () => undefined),
	hasWorkspacePermissionPending: () => false,
	rememberPermissionPendingOriginal: jest.fn(),
} }));

const projectId = 'markdown-book-files';
const original = '# 第一章\n\n真实正文 $x^2$\n\n![图](../assets/a.png)\n';

beforeEach(async () => {
	jest.spyOn(quotaService, 'ensureSpace').mockResolvedValue();
	fileStoreService.setProjectId(projectId);
	await fileStoreService.initialize();
	for (const [id, path, content] of [
		['catalog', '/main.md', '# Book\n\n- chapters/one.md\n- chapters/two.md\n'],
		['one', '/chapters/one.md', original], ['two', '/chapters/two.md', '# Second\n\nContent\n'],
	]) await fileStoreService.db!.put('files', { id, path, name: path.split('/').at(-1), type: 'file', content, lastModified: 1, isBinary: false });
});
afterEach(async () => {
	for (const file of await fileStoreService.getAllFiles()) editorDraftService.discard({ projectId, fileId: file.id });
	await fileStoreService.cleanup();
	await deleteDB(`texlyre-project-${projectId}`);
	jest.restoreAllMocks();
});

it('loads chapter bytes before renaming and retains all body, math and relative assets', async () => {
	const snapshot = await readMarkdownBook();
	expect(snapshot.files.find(file => file.id === 'one')?.content).toBe(original);
	await renameMarkdownChapter(projectId, 'chapters/one.md', 'chapters/renamed.md', '新标题 $&');
	const file = await fileStoreService.getFileByPath('/chapters/renamed.md');
	expect(file?.id).toBe('one');
	expect(file?.content).toBe(original.replace('# 第一章', () => '# 新标题 $&'));
	expect((await readMarkdownBook()).catalog.chapters[0].path).toBe('chapters/renamed.md');
});

it('adds and deletes real chapter files, rejects collisions and retains the last chapter', async () => {
	await addMarkdownChapter(projectId, 'chapters/three.md', '第三章');
	expect((await fileStoreService.getFileByPath('/chapters/three.md'))?.content).toBe('# 第三章\n\n');
	await expect(addMarkdownChapter(projectId, 'chapters/one.md', 'Collision')).rejects.toThrow();
	expect((await fileStoreService.getFileByPath('/chapters/one.md'))?.content).toBe(original);
	await removeMarkdownChapter(projectId, 'chapters/three.md');
	await removeMarkdownChapter(projectId, 'chapters/two.md');
	await expect(removeMarkdownChapter(projectId, 'chapters/one.md')).rejects.toThrow();
	expect((await fileStoreService.getFileByPath('/chapters/one.md'))?.content).toBe(original);
});

it('explicitly saves an inactive visual draft and refuses an external-source conflict', async () => {
	const identity = { projectId, fileId: 'one' };
	editorDraftService.open(identity, original, false);
	editorDraftService.recordText(identity, original + '\n人工与琳的草稿');
	await saveProjectEditorDrafts(projectId);
	expect((await fileStoreService.getFile('one'))?.content).toBe(original + '\n人工与琳的草稿');
	expect(editorDraftService.peek(identity)?.dirty).toBe(false);
	editorDraftService.recordText(identity, 'local unsaved');
	const external = { ...(await fileStoreService.getFile('one'))!, content: 'external writer' };
	await fileStoreService.db!.put('files', external);
	await expect(saveProjectEditorDrafts(projectId)).rejects.toThrow();
	expect((await fileStoreService.getFile('one'))?.content).toBe('external writer');
	expect(editorDraftService.peek(identity)?.document.toString()).toBe('local unsaved');
	// Resolve the simulated conflict so the queued retry cannot escape the test.
	await fileStoreService.db!.put('files', { ...external, content: original + '\n人工与琳的草稿' });
	await saveProjectEditorDrafts(projectId);
	expect((await fileStoreService.getFile('one'))?.content).toBe('local unsaved');
});

it('leaves a fenced shell comment intact when giving a chapter its first title', async () => {
	const { withChapterTitle, markdownChapterTitle } = await import('@extras/viewers/milkdown/MarkdownBookFiles');
	const source = '~~~sh\r\n# comment\r\n~~~\r\n# Later';
	expect(markdownChapterTitle(source, 'chapters/one.md')).toBe('one');
	expect(withChapterTitle(source, 'New')).toBe('# New\r\n\r\n' + source);
	expect(withChapterTitle('\n# Old\n\n# Later', 'New')).toBe('\n# New\n\n# Later');
});

it('displays the manifest title and keeps it out of catalog edits', async () => {
	await fileStoreService.db!.put('files', { id: 'yaml', path: '/rinspace.yaml', name: 'rinspace.yaml', type: 'file', content: 'title: 新书名\nstatus: draft\n', lastModified: 1, isBinary: false });
	expect((await readMarkdownBook()).displayTitle).toBe('新书名');
	await addMarkdownChapter(projectId, 'chapters/three.md', '第三章');
	const updated = await readMarkdownBook();
	expect(updated.source).not.toContain('新书名');
	expect(updated.catalog.title).toBe('Book');
});
