// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { acceptPrefix, inlinePrompt, inlineTarget, markTarget, suggestions, type InlineMode, type InlineTarget } from './RinspaceAgentInline';
import { RinspaceAnswer } from './RinspaceAnswer';

type Props = {
	project: string; scope: string; readOnly: boolean; busy: boolean;
	request: (input: ReturnType<typeof inlinePrompt>) => Promise<string | undefined>;
	apply: (target: InlineTarget, replace: boolean, value: string) => Promise<void>;
	close: () => void;
};

export function InlinePanel({ project, scope, readOnly, busy, request, apply, close }: Props) {
	const [target, setTarget] = useState<InlineTarget>();
	const [mode, setMode] = useState<InlineMode>('explain');
	const [instruction, write] = useState('');
	const [answer, display] = useState('');
	const [options, offer] = useState<string[]>([]);
	const [index, pick] = useState(0);
	const [warning, warn] = useState('');
	const [paused, pause] = useState(false);
	const [position, move] = useState<{ left: number; top: number }>();
	const [pending, setPending] = useState(false);
	const active = useRef(true);
	const applying = useRef(false);
	const value = options[index] ?? '';
	const key = scope + ':pause:' + target?.language;
	useEffect(() => {
		let current = true;
		active.current = true;
		void inlineTarget(project).then(snapshot => {
			if (!current) return;
			let disabled = false;
			try { disabled = localStorage.getItem(scope + ':pause:' + snapshot.language) === 'yes'; } catch { /* Local only. */ }
			pause(disabled);
			setTarget(snapshot);
			setMode(snapshot.text || disabled || readOnly ? 'explain' : 'complete');
		}).catch(() => { if (current) warn('请在源码编辑器放置光标。富文本选区可转到面板。'); });
		return () => { current = false; active.current = false; };
	}, [project, scope, readOnly]);
	useEffect(() => {
		if (!target) return;
		const place = () => {
			const rect = target.view.dom.getBoundingClientRect();
			const anchor = target.view.coordsAtPos(Math.min(target.to, target.view.state.doc.length));
			if (window.innerWidth < 768 || rect.width < 360 || !anchor || anchor.bottom < rect.top ||
				anchor.top > rect.bottom || rect.left > window.innerWidth) { move(undefined); return; }
			move({ left: Math.max(8, Math.min(window.innerWidth - 366, anchor.left)),
				top: Math.max(8, Math.min(window.innerHeight - 312, anchor.bottom + 8)) });
		};
		const stale = () => {
			if (applying.current || !active.current || target.valid()) return;
			setTarget(undefined); move(undefined); offer([]); display('');
			warn('源码或选区已变化，旧建议已取消。');
		};
		place();
		window.addEventListener('resize', place);
		target.view.scrollDOM.addEventListener('scroll', place);
		const off = hostFileEditorService.subscribeActive(stale);
		const clean = markTarget(target, value, stale);
		return () => {
			clean?.(); off(); window.removeEventListener('resize', place);
			target.view.scrollDOM.removeEventListener('scroll', place);
		};
	}, [target, value, project]);
	const cancel = () => {
		if (applying.current) return;
		if (target?.valid()) target.view.focus();
		close();
	};
	const run = async () => {
		if (pending || busy || !target?.valid() || (mode === 'complete' && paused)) return;
		setPending(true); display(''); offer([]); pick(0); warn('');
		try {
			const result = await request(inlinePrompt(target, mode, instruction));
			if (!active.current || !target.valid()) return;
			if (!result) { warn('没有收到完整回答，请在面板查看任务状态。'); return; }
			const answers = mode === 'explain' ? [] : suggestions(result);
			if (answers.length) offer(answers);
			else display(result);
		} finally { setPending(false); }
	};
	const accept = async (unit: 'all' | 'word' | 'line') => {
		if (applying.current || readOnly || busy || !value || !target?.valid()) return;
		applying.current = true;
		const insert = acceptPrefix(value, unit);
		const view = target.view;
		let moved = false;
		const markMove = () => { moved = true; };
		view.dom.addEventListener('pointerdown', markMove);
		view.dom.addEventListener('keydown', markMove);
		try {
			await apply(target, mode === 'rewrite', insert);
			const rest = value.slice(insert.length);
			const pos = (mode === 'rewrite' ? target.from : target.to) + insert.length;
			const state = view.state;
			const caret = state.selection.main;
			const expected = target.source.slice(0, pos - insert.length) + insert + target.source.slice(target.to);
			if (!active.current || moved || view.composing || state.doc.toString() !== expected ||
				hostFileEditorService.activeEditor(project)?.adapter.element !== view.dom) throw new Error();
			// Inserting a host change can leave a zero-width selection before
			// the new text. Never reposition a cursor the author has moved.
			if (caret.empty && caret.head === target.to && caret.head !== pos)
				view.dispatch({ selection: { anchor: pos } });
			if (!rest) { view.focus(); close(); return; }
			const next = await inlineTarget(project);
			if (next.fileId !== target.fileId || next.from !== pos || next.from !== next.to || next.source !== expected)
				throw new Error();
			setTarget(next); offer([rest]); pick(0);
		} catch {
			offer([]); setTarget(undefined); move(undefined);
			warn('请核对当前版本和审阅记录，剩余建议已取消。');
		} finally {
			view.dom.removeEventListener('pointerdown', markMove);
			view.dom.removeEventListener('keydown', markMove);
			applying.current = false;
		}
	};
	const panel = <div className={'lin-inline lin-review' + (position ? ' floating' : '')}
		role="region" aria-label="琳的行内建议" style={position}
		onKeyDown={e => {
			if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
			if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); cancel(); }
			if (e.target instanceof HTMLInputElement && e.key === 'Enter' && !e.repeat) {
				e.preventDefault(); void run();
			}
		}}>
		{target && <>
			<small>{target.language} · {target.kind} · {target.location}</small>
			<select aria-label="行内操作" value={mode} disabled={busy || pending}
				onChange={e => { setMode(e.target.value as InlineMode); display(''); offer([]); warn(''); }}>
				<option value="explain">提问</option>
				{!readOnly && target.text && <option value="rewrite">局部改写</option>}
				{!readOnly && <option value="continue">续写</option>}
				{!readOnly && !target.text && !paused && <option value="complete">补全</option>}
			</select>
			<input type="text" autoFocus aria-label="行内要求" placeholder="补充要求" value={instruction}
				onChange={e => write(e.target.value)} />
			<button type="button" disabled={busy || pending} onClick={() => void run()}>发送给琳</button>
			{!readOnly && !target.text && <button type="button" disabled={busy || pending} onClick={() => {
				pause(!paused); offer([]); setMode(paused ? 'complete' : 'explain');
				try { localStorage.setItem(key, paused ? 'no' : 'yes'); } catch { /* Current task only. */ }
			}}>{paused ? '启用' : '暂停'} {target.language} 补全</button>}
		</>}
		{answer && <RinspaceAnswer source={answer} />}
		{target && value && <>
			{mode === 'rewrite' && <pre><del>{target.text}</del></pre>}
			<pre><ins>{value}</ins></pre>
			{options.length > 1 && <button type="button" onClick={() => pick((index + 1) % options.length)}>换一项 {index + 1}/{options.length}</button>}
			{mode !== 'rewrite' && <>
				<button type="button" disabled={busy} onClick={() => void accept('word')}>接受一词</button>
				<button type="button" disabled={busy} onClick={() => void accept('line')}>接受一行</button>
			</>}
			<button type="button" disabled={busy} onClick={() => void accept('all')}>接受全部</button>
		</>}
		{warning && <small role="status">{warning}</small>}
		<button type="button" onClick={close}>转到面板</button>
		<button type="button" onClick={cancel}>关闭行内建议</button>
	</div>;
	return position ? createPortal(panel, document.body) : panel;
}
