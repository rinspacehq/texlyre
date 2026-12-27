// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import type { Entry } from './RinspaceAgentArchive';
import { type AgentAction } from './RinspaceAgentActionsModel';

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
