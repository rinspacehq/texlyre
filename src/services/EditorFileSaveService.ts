// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';
import { autoSaveKey, autoSaveService } from './AutoSaveService';
import { editorDraftService } from './EditorDraftService';
import { fileStoreService } from './FileStoreService';
import { hostFileEditorService } from './HostFileEditorService';

/** Explicit Save All for Git/publishing, independent of periodic auto-save. */
export async function saveProjectEditorDrafts(projectId: string): Promise<void> {
	const assertProject = () => {
		if (fileStoreService.getCurrentProjectId() !== projectId)
			throw new Error(t('The file was not saved in browser storage'));
	};
	assertProject();
	for (const { fileId, content } of hostFileEditorService.collect(projectId)) {
		editorDraftService.recordText({ projectId, fileId }, content);
	}
	await autoSaveService.flushPendingSaves(projectId);
	assertProject();
	for (const draft of editorDraftService.listDirty(projectId)) {
		const identity = { projectId, fileId: draft.fileId };
		const content = draft.document.toString();
		await autoSaveService.saveNow(autoSaveKey(projectId, draft.fileId), content, async (_key, value) => {
			assertProject();
			const latest = editorDraftService.peek(identity);
			if (!latest) throw new Error(t('The file was not saved in browser storage'));
			const result = await fileStoreService.updateFileContentIfUnchanged(
				draft.fileId, latest.savedDocument.toString(), value,
			);
			if (result.status !== 'updated')
				throw new Error(t('The file changed outside this editor. Your unsaved draft has been retained.'));
			editorDraftService.markSaved(identity, value);
		});
	}
	assertProject();
	if (editorDraftService.listDirty(projectId).length)
		throw new Error(t('The document changed while saving. Save the latest changes before publishing.'));
}
