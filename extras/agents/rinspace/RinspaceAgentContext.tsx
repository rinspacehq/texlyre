// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { fileStoreService } from '@/services/FileStoreService';
import { gitService } from '@/services/GitService';
import { groupReference, type useReferences } from './RinspaceAgentReferences';
import { byteSize, withReferences } from './RinspaceAgentPrompt';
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

export function AgentContextBar({ projectId, pinned, references, editor, diagnostics, version }: {
	projectId: string; pinned: Reference[]; references: ReturnType<typeof useReferences>;
	editor: ReturnType<typeof useEditorContext>; diagnostics: RinspaceAgentDiagnosticSource[]; version?: string;
}) {
	const { catalog, open, setOpen, update: onChange } = references;
	const [loading, busy] = useState(false);
	const [filter, setFilter] = useState('');
	const [notice, setNotice] = useState('');
	const matches = (s: string) => s.toLowerCase().includes(filter.trim().toLowerCase());
	const changes = async () => {
		busy(true);
		try {
			const [staged, work] = await Promise.all([gitService.getChanges(projectId), gitService.getWorktreeChanges(projectId)]);
			if (fileStoreService.getCurrentProjectId() !== projectId) return;
			const paths = new Set([...staged, ...work].map(item => item.path.replace(/^\//, '')));
			const files = catalog.documents.filter(ref => paths.has(ref.path)).map(ref => ref.path);
			if (files.length) add(groupReference('Git 变更', files));
			else setNotice('暂无可引用的变更');
		} catch { setNotice('暂时无法读取变更'); }
		finally { busy(false); }
	};
	const opened = () => {
		const ids = new Set(hostFileEditorService.collect(projectId).map(item => item.fileId));
		const paths = catalog.documents.filter(ref => ref.fileId && ids.has(ref.fileId)).map(ref => ref.path);
		if (editor.current && !paths.includes(editor.current.path)) paths.push(editor.current.path);
		if (paths.length) add(groupReference('打开的文档', paths));
		else setNotice('没有打开的文档');
	};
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
			<small>{byteSize(withReferences('', temporary ? [...pinned, temporary] : pinned))} 字节引用 · 排除隐藏文件和二进制内容</small>
			<label><input type="checkbox" checked={references.outline} onChange={references.toggleOutline} />
				自动附带项目目录与活动文件名，最多 2 KiB</label>
			<button type="button" onClick={opened}>打开的文档</button>
			<button type="button" disabled={loading} onClick={() => void changes()}>Git 变更</button>
			{editor.current && <button type="button" onClick={() => add({ path: editor.current!.path, fileId: editor.current!.fileId })}>当前文件 · {editor.current.path}</button>}
			{diagnostics.filter(d => d.error || d.log).map(d => <button key={d.id} type="button" onClick={() => add({
				path: d.id + ' 编译诊断', location: version ? '编译版本 ' + version : undefined, text: [d.error, d.log].filter(Boolean).join('\n').slice(0, 3500),
			})}>{d.id} 编译诊断</button>)}
			{Array.from(catalog.folders).filter(([p]) => matches(p)).slice(0, 12).map(([path, files]) =>
				<button key={path} type="button" onClick={() => add(groupReference(path, files))}>{path} · {files.length} 个文件</button>)}
			{catalog.documents.filter(ref => matches(ref.path)).slice(0, 40).map(ref =>
				<button key={ref.path} type="button" onClick={() => add(ref)}>{ref.path}</button>)}
			{catalog.images.some(matches) && <small>当前模型不支持图片，图片不会发送。</small>}
			{catalog.images.filter(matches).slice(0, 5).map(path => <button type="button" key={path} disabled>{path}</button>)}
		</div>}
		{pinned.map((ref, i) => <span key={i} className="lin-reference" title={ref.text || ref.path}>
			<span>{label(ref)}{references.stale(ref) && ' · 已失效'}</span><button type="button" aria-label={'移除 ' + label(ref)} onClick={() => { onChange(pinned.filter((_, n) => n !== i)); setNotice(''); }}>×</button></span>)}
		{temporary && <span className="lin-reference temporary" title={temporary.text}>
			<button type="button" onClick={() => hostFileEditorService.activeEditor(projectId)?.adapter.focus?.()}>{label(temporary)}</button>
			<button type="button" onClick={() => { if (add(temporary)) editor.dismiss(temporary); }}>固定</button>
			<button type="button" aria-label="移除选区" onClick={() => { references.exclude(temporary); editor.dismiss(temporary); }}>×</button>
		</span>}
		{(notice || editor.error || references.error) && <small>{notice || editor.error || references.error}</small>}
	</div>;
}
