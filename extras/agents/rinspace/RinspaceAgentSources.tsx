// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { fileStoreService } from '@/services/FileStoreService';
import { editorDraftService } from '@/services/EditorDraftService';
import { collabService } from '@/services/CollabService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { gotoEditor } from '@/utils/editorNavigator';
import { referencePath } from './RinspaceAgentFiles';
import { sha256 } from './RinspaceAgentCommitScope';

type Source = { path: string; line: number; id: string; digest: string };
function record(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sources(output: unknown): Source[] {
	if (!record(output) || output.ok !== true) return [];
	const groups = Array.isArray(output.files) ? output.files : Array.isArray(output.results) ? output.results :
		Array.isArray(output.sources) ? output.sources.flatMap(s => record(s) && Array.isArray(s.diagnostics) ? s.diagnostics : []) : [];
	const result: Source[] = [];
	for (const file of groups) {
		if (!record(file) || typeof file.fileId !== 'string' || typeof file.path !== 'string' ||
			typeof file.contentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.contentSha256)) continue;
		const lines = Array.isArray(file.matches) ? file.matches.flatMap(m => record(m) ? [m.line] : []) : [file.startLine ?? file.line];
		for (const line of new Set(lines)) {
			if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) continue;
			result.push({ path: file.path, line, id: file.fileId, digest: file.contentSha256 });
			if (result.length >= 12) return result;
		}
	}
	return result;
}

export async function goToSource(projectId: string, source: Omit<Source, 'digest'> & { digest?: string }) {
	const active = () => fileStoreService.getCurrentProjectId() === projectId;
	if (!active()) return false;
	const file = await fileStoreService.getFile(source.id);
	if (!active() || !file || referencePath(file) !== source.path || file.id !== source.id) return false;
	const live = file.documentId ? await collabService.readDocumentContent(projectId, file.documentId)
		: hostFileEditorService.read(projectId, file.id);
	const value = live ?? editorDraftService.peek({ projectId, fileId: file.id })?.document.toString() ?? file.content;
	if (value === undefined || (source.digest && await sha256(value) !== source.digest) || !active()) return false;
	const target = file.documentId ? { kind: 'document' as const, documentId: file.documentId } :
		{ kind: 'file' as const, fileId: file.id };
	const editor = hostFileEditorService.activeEditor(projectId);
	const here = file.documentId ? editor?.documentId === file.documentId : editor?.fileId === file.id;
	gotoEditor(target, { line: source.line }, { waitForReady: !here });
	if (!here) document.dispatchEvent(new CustomEvent('navigate-to-compiled-file', { detail: { filePath: file.path } }));
	return true;
}

export function AgentSources({ projectId, output }: { projectId: string; output: unknown }) {
	const [error, notice] = useState('');
	const items = sources(output);
	if (!items.length) return null;
	const jump = async (item: Source) => {
		try { if (await goToSource(projectId, item)) { notice(''); return; } }
		catch { /* The selected version is no longer accessible. */ }
		notice('来源已变化，请重新检索。');
	};
	return <div className="lin-sources">
		{items.map((item, i) => <button type="button" key={i} className="lin-copy"
			onClick={() => void jump(item)}>{item.path} · {item.line}</button>)}
		{error && <small role="status">{error}</small>}
	</div>;
}
