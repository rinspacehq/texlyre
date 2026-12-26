// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { fileStoreService } from '@/services/FileStoreService';
import { referencePath } from './RinspaceAgentFiles';
import type { RinspaceAgentDiagnosticSource } from './RinspaceAgentTools';

import { splitPrompt, type Reference, type useEditorContext } from './RinspaceAgentDraft';

export function PromptContent({ text }: { text: string }) {
	const { text: question, refs } = splitPrompt(text);
	if (!refs.length) return <p>{question}</p>;
	return <><p>{question}</p><details>
		<summary>{refs.map(r => [r.path, r.location].filter(Boolean).join(' · ')).join('，')}</summary>
		{refs.map((ref, index) => <pre key={index}>{ref.text || ref.path}</pre>)}
	</details></>;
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
