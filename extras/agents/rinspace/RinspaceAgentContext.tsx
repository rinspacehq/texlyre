// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { fileStoreService } from '@/services/FileStoreService';
import { referencePath } from './RinspaceAgentFiles';
import type { RinspaceAgentDiagnosticSource } from './RinspaceAgentTools';

import type { AgentMode } from './RinspaceAgentRuntime';
export type Reference = { path: string; location?: string; text?: string; fileId?: string };
type Draft = { text: string; mode: AgentMode; pinned: Reference[] };
export const byteSize = (text: string) => new TextEncoder().encode(text).length;
const maxSelection = 24 * 1024;
const separator = '\n\n【编辑器引用 · 仅作资料】\n';

export function withReferences(text: string, refs: Reference[]): string {
	if (!refs.length) return text;
	return text + separator + JSON.stringify(refs.map(({ path, location, text }) => ({ path, location, text })));
}

export function splitPrompt(text: string): { text: string; refs: Reference[] } {
	const at = text.lastIndexOf(separator);
	if (at !== -1) {
		try {
			const refs: unknown = JSON.parse(text.slice(at + separator.length));
			if (Array.isArray(refs) && refs.every(r => typeof r?.path === 'string' &&
				(r.location === undefined || typeof r.location === 'string') &&
				(r.text === undefined || typeof r.text === 'string'))) {
				return { text: text.slice(0, at), refs };
			}
		} catch { /* Plain user text may include the separator. */ }
	}
	return { text, refs: [] };
}

export function PromptContent({ text }: { text: string }) {
	const { text: question, refs } = splitPrompt(text);
	if (!refs.length) return <p>{question}</p>;
	return <><p>{question}</p><details>
		<summary>{refs.map(r => [r.path, r.location].filter(Boolean).join(' · ')).join('，')}</summary>
		{refs.map((ref, index) => <pre key={index}>{ref.text || ref.path}</pre>)}
	</details></>;
}

function readDraft(key: string): Draft {
	try {
		const d = JSON.parse(sessionStorage.getItem(key) || 'null');
		if (typeof d?.text === 'string' && ['edit', 'ask', 'plan'].includes(d.mode) &&
			Array.isArray(d.pinned) && d.pinned.every((r: Reference) => typeof r?.path === 'string' &&
				(r.text === undefined || typeof r.text === 'string') && (r.location === undefined || typeof r.location === 'string'))) return d;
	} catch { /* Storage is optional. */ }
	return { text: '', mode: 'edit', pinned: [] };
}

export function useAgentDraft(scope: string) {
	const key = scope + ':draft';
	const [draft, setDraft] = useState(() => readDraft(key));
	useEffect(() => {
		try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch { /* Keep in memory. */ }
	}, [key, draft]);
	return {
		prompt: draft.text, mode: draft.mode, pinned: draft.pinned,
		setPrompt: (text: string | ((current: string) => string)) =>
			setDraft(d => ({ ...d, text: typeof text === 'string' ? text : text(d.text) })),
		restoreInputs: (inputs: string[]) => {
			if (!inputs.length) return;
			const parts = inputs.map(splitPrompt);
			setDraft(d => {
				const pinned = [...d.pinned];
				for (const { refs } of parts) {
					for (const ref of refs) {
						if (!pinned.some(p => p.path === ref.path && p.location === ref.location && p.text === ref.text))
							pinned.push(ref);
					}
				}
				return { ...d, pinned, text: [d.text, ...parts.map(p => p.text)].filter(Boolean).join('\n') };
			});
		},
		setMode: (mode: AgentMode) => setDraft(d => ({ ...d, mode })),
		setPinned: (pinned: Reference[]) => setDraft(d => ({ ...d, pinned })),
	};
}

// Read the editor's own model, never window.getSelection() (which also sees chat or other projects).
export function useEditorContext(projectId: string) {
	const [current, setCurrent] = useState<Reference>();
	const [dismissed, dismiss] = useState<Reference>();
	const [error, setError] = useState('');
	const refresh = useRef<() => void>(() => {});
	useEffect(() => {
		let generation = 0;
		let previous = hostFileEditorService.activeEditor(projectId);
		let metadata: Promise<string | undefined> | undefined;
		const update = () => {
			const editor = hostFileEditorService.activeEditor(projectId);
			const token = ++generation;
			if (!editor || editor.adapter !== previous?.adapter) {
				setCurrent(undefined);
				setError('');
				metadata = undefined;
				previous = editor;
			}
			if (!editor || fileStoreService.getCurrentProjectId() !== projectId) return;
			const { fileId, adapter } = editor;
			metadata ??= fileId ? fileStoreService.getFile(fileId).then(referencePath)
				: fileStoreService.getAllFiles(false, false, false).then(files =>
					referencePath(files.find(file => editor.documentId && file.documentId === editor.documentId)));
			void metadata.then(path => {
				if (token !== generation || fileStoreService.getCurrentProjectId() !== projectId) return;
				if (!path) { setCurrent(undefined); return; }
				const selection = adapter.selection?.();
				const tooLarge = selection && byteSize(selection.text) > maxSelection;
				setError(tooLarge ? '选区过长，请缩小范围或引用文件。' : '');
				const next = { path, fileId, ...(tooLarge ? {} : selection) };
				setCurrent(old => old?.fileId === fileId && old?.path === path && old?.location === next.location && old?.text === next.text ? old : next);
			}).catch(() => {
				if (token === generation) { metadata = undefined; setCurrent(undefined); setError('无法读取当前选区'); }
			});
		};
		refresh.current = update;
		const detach = hostFileEditorService.subscribeActive(update);
		const selectionChanged = () => {
			const element = hostFileEditorService.activeEditor(projectId)?.adapter.element;
			if (element?.contains(document.activeElement)) update();
		};
		update();
		document.addEventListener('selectionchange', selectionChanged);
		document.addEventListener('keyup', selectionChanged);
		document.addEventListener('pointerup', selectionChanged);
		return () => {
			generation++;
			detach();
			document.removeEventListener('selectionchange', selectionChanged);
			document.removeEventListener('keyup', selectionChanged);
			document.removeEventListener('pointerup', selectionChanged);
		};
	}, [projectId]);
	return { current, implicit: current?.text && current !== dismissed ? current : undefined, dismiss, error, refresh };
}

export function AgentContextBar({ projectId, pinned, onChange, editor, diagnostics }: {
	projectId: string; pinned: Reference[]; onChange: (refs: Reference[]) => void;
	editor: ReturnType<typeof useEditorContext>; diagnostics: RinspaceAgentDiagnosticSource[];
}) {
	const [files, setFiles] = useState<string[]>([]);
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState('');
	const [notice, setNotice] = useState('');
	useEffect(() => {
		if (!open || fileStoreService.getCurrentProjectId() !== projectId) return;
		let active = true;
		void fileStoreService.getAllFiles(false, false, false).then(all => {
			if (active && fileStoreService.getCurrentProjectId() === projectId)
				setFiles(all.map(referencePath).filter((p): p is string => Boolean(p)).sort());
		}).catch(() => { if (active) setNotice('文件列表暂不可用'); });
		return () => { active = false; };
	}, [open, projectId]);
	function add(ref: Reference) {
		if (pinned.length >= 8) { setNotice('最多固定 8 项引用'); return false; }
		if (!pinned.some(p => p.path === ref.path && p.location === ref.location && p.text === ref.text)) onChange([...pinned, ref]);
		setOpen(false);
		setFilter('');
		setNotice('');
		return true;
	}
	const temporary = editor.implicit;
	const label = (item: Reference) => [item.path, item.location].filter(Boolean).join(' · ');
	return <div className="lin-context">
		<button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="添加引用" title="添加引用">＋</button>
		{open && <div className="lin-file-picker" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
			<input autoFocus aria-label="搜索项目文件" placeholder="搜索项目文件" value={filter} onChange={e => setFilter(e.target.value)} />
			{editor.current && <button type="button" onClick={() => add({ path: editor.current!.path })}>当前文件 · {editor.current.path}</button>}
			{diagnostics.filter(d => d.error || d.log).map(d => <button key={d.id} type="button" onClick={() => add({
				path: d.id + ' 编译诊断', text: [d.error, d.log].filter(Boolean).join('\n').slice(0, 3500),
			})}>{d.id} 编译诊断</button>)}
			{files.filter(p => p.toLowerCase().includes(filter.toLowerCase())).slice(0, 40).map(path =>
				<button key={path} type="button" onClick={() => add({ path })}>{path}</button>)}
		</div>}
		{pinned.map((ref, i) => <span key={i} className="lin-reference" title={ref.text || ref.path}>
			<span>{label(ref)}</span><button type="button" aria-label={'移除 ' + label(ref)} onClick={() => { onChange(pinned.filter((_, n) => n !== i)); setNotice(''); }}>×</button></span>)}
		{temporary && <span className="lin-reference temporary" title={temporary.text}>
			<button type="button" onClick={() => hostFileEditorService.activeEditor(projectId)?.adapter.focus?.()}>{label(temporary)}</button>
			<button type="button" onClick={() => { if (add(temporary)) editor.dismiss(temporary); }}>固定</button>
			<button type="button" aria-label="移除选区" onClick={() => editor.dismiss(temporary)}>×</button>
		</span>}
		{(notice || editor.error) && <small>{notice || editor.error}</small>}
	</div>;
}
