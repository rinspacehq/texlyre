// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';
import { nanoid } from 'nanoid';
import { fileStoreService } from '@/services/FileStoreService';
import { editorDraftService } from '@/services/EditorDraftService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { HostDocumentEditOrigin } from '@/services/DocumentTextEdits';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import { loadRinspaceSession } from './RinspaceSession';
import { markdownFileText } from '../../viewers/milkdown/MarkdownBookFiles';
import { legacyDraftBelongs, legacyDraftTarget, type LegacyMarkdownDraft } from './RinspaceLegacyMarkdownDraft';

const hash = async (bytes: BufferSource) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');

export async function restoreLegacyMarkdownDraft(actor: string, projectId: string, project: WorkspaceCatalogProject, draft: LegacyMarkdownDraft, expected: string): Promise<string> {
	const session = await loadRinspaceSession();
	if (session.user.id !== actor || !legacyDraftBelongs(draft, actor, project)) throw new Error(t('The account or draft changed'));
	const target = await legacyDraftTarget(projectId, project, draft, true);
	if (target.content !== expected) throw new Error(t('The manuscript changed. Review the draft again.'));
	const assets = draft.repositoryFiles ?? [];
	if (!Array.isArray(assets) || assets.length > 512) throw new Error(t('The draft contains too many assets'));
	for (const asset of assets) {
		if (asset.delete) throw new Error(t('The draft contains asset deletions. Review it in the previous editor.'));
		if (!/^assets\/(?:images\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)|quiver\/[a-z0-9][a-z0-9_-]{0,63}\.(?:svg|tikzcd|pending\.tikzcd))$/.test(asset.path)) throw new Error(t('Invalid draft asset path'));
		const content = Uint8Array.from(atob(asset.content), value => value.charCodeAt(0));
		if (content.byteLength > 10 * 1024 * 1024) throw new Error(t('Draft asset exceeds 10 MB'));
		const digest = await hash(content);
		if (digest !== asset.sha256) throw new Error(t('Draft asset checksum mismatch'));
		if (fileStoreService.getCurrentProjectId() !== projectId) throw new Error(t('Workspace changed'));
		const stored = await fileStoreService.getFileByPath(`/${asset.path}`);
		if (stored) {
			const bytes = typeof stored.content === 'string' ? new TextEncoder().encode(stored.content) : stored.content;
			if (!bytes || await hash(bytes) !== digest) throw new Error(t('An existing project asset differs. The original draft is retained.'));
		} else {
			const created = await fileStoreService.createFileIfAbsent({ id: nanoid(), path: `/${asset.path}`, name: asset.path.split('/').pop()!, type: 'file', content: content.buffer, mimeType: asset.mediaType, isBinary: true, lastModified: Date.now() });
			if (created.status !== 'created') throw new Error(t('An asset changed while restoring the draft'));
		}
	}
	const latest = await legacyDraftTarget(projectId, project, draft, true);
	if (latest.content !== expected) throw new Error(t('The manuscript changed. Review the draft again.'));
	const identity = { projectId, fileId: target.file.id };
	const result = hostFileEditorService.apply(projectId, target.file.id, expected,
		[{ from: 0, to: expected.length, insert: draft.markdown }], new HostDocumentEditOrigin('legacy-draft-recovery', crypto.randomUUID()));
	if (result.status === 'conflict') throw new Error(t('The manuscript changed. Review the draft again.'));
	if (!editorDraftService.peek(identity)) editorDraftService.open(identity, markdownFileText(target.file), false);
	editorDraftService.recordText(identity, draft.markdown);
	// Original browser/account recovery entries remain untouched, including assets.
	return target.file.path;
}
