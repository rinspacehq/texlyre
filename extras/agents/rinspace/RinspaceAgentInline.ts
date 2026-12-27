// SPDX-License-Identifier: AGPL-3.0-or-later
import { Compartment, StateEffect } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { fileStoreService } from '@/services/FileStoreService';
import { referencePath } from './RinspaceAgentFiles';
import { byteSize, type Reference } from './RinspaceAgentPrompt';

export type InlineMode = 'explain' | 'rewrite' | 'continue' | 'complete';
export type InlineTarget = {
	path: string; fileId: string; view: EditorView; source: string;
	from: number; to: number; text: string; location: string; language: string;
	kind: string; valid(): boolean; writable(): boolean;
};

export function syntaxAt(path: string, prefix: string) {
	const language = /\.md$/i.test(path) ? 'Markdown' : /\.typ$/i.test(path) ? 'Typst' :
		/\.(tex|ltx|latex)$/i.test(path) ? 'LaTeX' : '文本';
	const rows = prefix.split('\n');
	let fence = '', display = false;
	for (const text of rows) {
		const boundary = text.match(/^ {0,3}(`{3,}|~{3,})/);
		if (boundary) {
			if (!fence) fence = boundary[1];
			else if (boundary[1].startsWith(fence)) fence = '';
			continue;
		}
		if (fence === 'verbatim' && /\\end\{(?:verbatim|lstlisting|minted)\}/.test(text)) fence = '';
		if (fence) continue;
		if (/\\begin\{(?:verbatim|lstlisting|minted)\}/.test(text)) fence = 'verbatim';
		if ((text.match(/(?<!\\)\$\$/g)?.length ?? 0) % 2) display = !display;
		if (/\\\[|\\begin\{(?:align|equation|gather)\*?\}/.test(text)) display = true;
		if (/\\\]|\\end\{(?:align|equation|gather)\*?\}/.test(text)) display = false;
	}
	const last = rows.at(-1) ?? '';
	const code = fence || (last.match(/(?<!\\)`/g)?.length ?? 0) % 2;
	const formula = display || (last.match(/(?<!\\)\$/g)?.length ?? 0) % 2 || last.lastIndexOf('\\(') > last.lastIndexOf('\\)');
	return { language, kind: code ? '代码' : formula ? '公式' : '正文' };
}

export async function inlineTarget(project: string): Promise<InlineTarget> {
	const active = hostFileEditorService.activeEditor(project);
	const view = active?.adapter.element && EditorView.findFromDOM(active.adapter.element);
	if (!view || view.composing || view.state.selection.ranges.length !== 1)
		throw new Error('请在源码编辑器中放置光标或选择文字。');
	const { doc, selection } = view.state;
	const { from, to } = selection.main;
	const valid = () => {
		const now = hostFileEditorService.activeEditor(project);
		return now?.adapter === active.adapter && view.dom.isConnected && !view.composing &&
			fileStoreService.getCurrentProjectId() === project && view.state.doc === doc && view.state.selection.eq(selection);
	};
	const file = active.fileId ? await fileStoreService.getFile(active.fileId) :
		(await fileStoreService.getAllFiles(false, false, false)).find(f => active.documentId && active.documentId === f.documentId);
	const path = referencePath(file);
	if (!file || !path || !valid() || doc.length > 1024 * 1024) throw new Error('当前文件不支持行内操作。');
	const text = doc.sliceString(from, to);
	if (byteSize(text) > 24000) throw new Error('选区过长，请缩小范围。');
	const pos = (offset: number) => {
		const row = doc.lineAt(offset);
		return row.number + ':' + (offset - row.from + 1);
	};
	return {
		path, fileId: file.id, view, valid, from, to, text,
		writable: () => !view.state.readOnly && view.state.facet(EditorView.editable), source: doc.toString(),
		location: pos(from) + '–' + pos(to), ...syntaxAt(path, doc.sliceString(0, from)),
	};
}

export function inlinePrompt(target: InlineTarget, mode: InlineMode, request: string) {
	const { path, location, language, kind, text, from, to, source } = target;
	const ref: Reference = { path, location, text: JSON.stringify({
		before: source.slice(Math.max(0, from - 700), from), selection: text, after: source.slice(to, to + 240),
	}) };
	const action = mode === 'explain' ? '解释选区或光标附近的内容，指出推理依据。' :
		mode === 'rewrite' ? '改写选区内容，保留原意和公式。' :
		mode === 'continue' ? '从选区末尾继续写，不重复原文。' : '补全光标处的内容，给出至多三个简短候选。';
	const format = mode === 'explain' ? '' : '仅返回 JSON 对象 {"suggestions":["可直接插入的完整文本"]}，不附其他说明。';
	return { text: [language + ' · ' + kind, action, request.trim(), format].filter(Boolean).join('\n'), ref };
}

export function suggestions(reply: string) {
	try {
		const raw = reply.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/i, '$1');
		const items: unknown = JSON.parse(raw)?.suggestions;
		if (!Array.isArray(items)) return [];
		return Array.from(new Set(items.filter((s): s is string => typeof s === 'string' &&
			!!s.trim() && !s.includes('\0') && byteSize(s) <= 24576))).slice(0, 3);
	} catch { return []; }
}

export function acceptPrefix(value: string, unit: 'all' | 'word' | 'line') {
	if (unit === 'line') return value.match(/^[^\n]*\n?/)?.[0] ?? value;
	if (unit === 'word') {
		if (typeof Intl.Segmenter !== 'function') return value.match(/^\s*(?:[A-Za-z0-9]+|.)/u)?.[0] ?? value;
		let prefix = '';
		for (const { segment } of new Intl.Segmenter('zh', { granularity: 'word' }).segment(value)) {
			prefix += segment;
			if (segment.trim()) break;
		}
		return prefix;
	}
	return value;
}

const previewSlot = new Compartment();
class Proposal extends WidgetType {
	constructor(readonly text: string) { super(); }
	toDOM() {
		const span = document.createElement('span');
		span.className = 'lin-ghost';
		span.setAttribute('aria-hidden', 'true');
		span.textContent = this.text.split('\n', 1)[0].slice(0, 180);
		return span;
	}
}

export function markTarget(target: InlineTarget, preview: string, invalidate: () => void) {
	const { view, from, to } = target;
	if (!target.valid()) { invalidate(); return; }
	const marks = [];
	if (from < to) marks.push(Decoration.mark({ class: 'lin-inline-range' }).range(from, to));
	if (preview) marks.push(Decoration.widget({ widget: new Proposal(preview), side: 1 }).range(to));
	const extension = [
		EditorView.decorations.of(Decoration.set(marks, true)),
		EditorView.updateListener.of(update => {
			if ((update.docChanged || update.selectionSet) && !target.valid()) queueMicrotask(invalidate);
		}),
	];
	const effects = previewSlot.get(view.state) ? previewSlot.reconfigure(extension) :
		StateEffect.appendConfig.of(previewSlot.of(extension));
	view.dispatch({ effects });
	return () => {
		if (view.dom.isConnected && previewSlot.get(view.state)) view.dispatch({ effects: previewSlot.reconfigure([]) });
	};
}
