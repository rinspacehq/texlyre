// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import type { AgentMode } from './RinspaceAgentRuntime';
import type { Entry } from './RinspaceAgentArchive';

export type AgentAction = { id: string; title: string; mode: AgentMode; prompt: string };
export function availableActions(source: { entry: string; book: boolean } | undefined,
	selection: string | undefined, diagnostics: boolean, readOnly: boolean) {
	const items: AgentAction[] = [];
	const add = (id: string, title: string, mode: AgentMode, prompt: string) => {
		if (!readOnly || mode !== 'edit') items.push({ id, title, mode, prompt });
	};
	const target = selection ? '选区' : source?.book ? '当前章节' : '文章';
	if (diagnostics) add('fix', '修复编译错误', 'edit', '按当前入口重新编译，先修首个错误。复编后列出已解决和遗留的问题。');
	if (selection) {
		add('explain', '解释选区', 'ask', '逐步解释选区中的符号、假设和推理依据。');
		if (/^[\p{L}\p{N}_.:-]{1,160}$/u.test(selection)) add('rename', '批量改名', 'edit', '');
		add('rewrite', '润色选区', 'edit', '只润色选区，保留数学公式、引用和原意，列出修改。');
		if (/!\[[^\]]*\]\([^)]+\)|\\includegraphics|#image\(/.test(selection))
			add('alt', '起草图片替代文字', 'ask', '根据选区的图注和相邻正文起草替代文字。标出无法从文字确认的部分，不推测图中细节。');
	}
	if (source?.book) add('chapters', '核对目录和章序', 'ask', '从配置入口核对目录、章序和交叉引用。列出缺失和重复项。');
	add('review', '审阅' + target, 'ask', '审阅' + target + '的证明、符号、引文和假设。按源文件行号列证据与待核实处，不改动文件。');
	add('plan', '制定修改计划', 'plan', '检查' + target + '，为论证和结构的改进列出计划与验收条件。');
	add('references', '核对引用', 'ask', '检查' + target + '中的标签与文献引用，列出缺失定义和歧义。');
	if (source && !/\.md$/i.test(source.entry)) add('compile', '编译并定位首个问题', 'edit', '按当前配置入口编译，说明首个问题的位置和修复方案，暂不改动源码。');
	return items;
}

export function ActionList({ actions, choose, query = '' }: {
	actions: AgentAction[]; choose: (action: AgentAction) => void; query?: string;
}) {
	return <>{actions.filter(a => ('/' + a.id + ' ' + a.title).includes(query.trim().toLowerCase())).map(a =>
		<button type="button" key={a.id} onClick={() => choose(a)}>{a.title} <small>/{a.id}</small></button>)}</>;
}

export function ActionPalette({ actions, choose, close, settings }: {
	actions: AgentAction[]; choose: (action: AgentAction) => void; close: () => void; settings: () => void;
}) {
	const [query, filter] = useState('');
	const root = useRef<HTMLDivElement>(null);
	return <div className="lin-actions lin-review" ref={root} role="region" aria-label="琳的命令" onKeyDown={e => {
		if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
		if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			const list = Array.from(root.current?.querySelectorAll<HTMLElement>('input,button') ?? []);
			const i = list.indexOf(document.activeElement as HTMLElement);
			e.preventDefault();
			list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
		}
		if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
			e.preventDefault(); root.current?.querySelector('button')?.click();
		}
	}}>
		<input type="search" autoFocus aria-label="搜索操作和设置" value={query} onChange={e => filter(e.target.value)} />
		<ActionList actions={actions} choose={choose} query={query} />
		{'设置 偏好 模型 预算 索引 术语 费用'.includes(query.trim()) && <button type="button" onClick={settings}>打开能力和偏好设置</button>}
		<button type="button" onClick={close}>关闭命令</button>
	</div>;
}

export function StartActions({ actions, choose, recent, history }: {
	actions: AgentAction[]; choose: (action: AgentAction) => void; recent?: Entry; history: () => void;
}) {
	return <div className="lin-starters">
		<ActionList actions={actions.slice(0, 3)} choose={choose} />
		{recent && <button type="button" onClick={history}>最近任务 · {(recent.title ?? recent.lines[0]?.text)?.slice(0, 42)}</button>}
		<small>Ctrl / ⌘ + Alt + I · 命令 · Shift 右键打开系统菜单</small>
	</div>;
}


export function SelectionActions({ projectId, text, actions, choose, settings }: {
	projectId: string; text: string; actions: AgentAction[];
	choose: (action: AgentAction) => void; settings: () => void;
}) {
	const [position, set] = useState<{ x: number; y: number }>();
	const menu = useRef<HTMLDivElement>(null);
	useEffect(() => {
		set(undefined);
		const open = (e: MouseEvent) => {
			if (e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey || !(e.target instanceof Element)) return;
			const editor = hostFileEditorService.activeEditor(projectId);
			if (!editor?.adapter.element?.contains(e.target) || editor.adapter.selection?.()?.text !== text) return;
			const view = EditorView.findFromDOM(e.target as HTMLElement);
			if (!view || view.state.selection.ranges.length !== 1 || view.composing) return;
			const at = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
			const { from, to } = view.state.selection.main;
			if (from === to || at < from || at > to) return;
			e.preventDefault();
			set({ x: e.clientX, y: e.clientY });
		};
		const outside = (e: Event) => {
			if (menu.current && !menu.current.contains(e.target as Node)) set(undefined);
		};
		document.addEventListener('contextmenu', open);
		document.addEventListener('pointerdown', outside, true);
		document.addEventListener('focusin', outside);
		return () => {
			document.removeEventListener('contextmenu', open);
			document.removeEventListener('pointerdown', outside, true);
			document.removeEventListener('focusin', outside);
		};
	}, [projectId, text]);
	if (!position) return null;
	return createPortal(<div className="lin-inline floating" ref={menu} style={{
		left: Math.max(0, Math.min(position.x, window.innerWidth - 362)),
		top: Math.max(0, Math.min(position.y, window.innerHeight - 304)),
	}}>
		<ActionPalette actions={actions} choose={action => {
			set(undefined);
			if (hostFileEditorService.activeEditor(projectId)?.adapter.selection?.()?.text === text) choose(action);
		}} close={() => { set(undefined); hostFileEditorService.activeEditor(projectId)?.adapter.focus?.(); }}
			settings={() => { set(undefined); settings(); }} />
	</div>, document.body);
}
