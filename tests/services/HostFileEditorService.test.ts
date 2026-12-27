// SPDX-License-Identifier: AGPL-3.0-or-later
import { history, redo, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from 'codemirror';

import { HostDocumentEditOrigin } from '@src/services/DocumentTextEdits';
import {
	hostFileEditOrigin,
	HostFileEditorService,
} from '@src/services/HostFileEditorService';

test('applies one identified host transaction with isolated undo and redo', () => {
	const parent = document.createElement('div');
	document.body.append(parent);
	const seenOrigins: HostDocumentEditOrigin[] = [];
	const view = new EditorView({
		parent,
		state: EditorState.create({
			doc: '中文 source $x^2$',
			extensions: [
				history(),
				EditorView.updateListener.of((update) => {
					for (const transaction of update.transactions) {
						const origin = transaction.annotation(hostFileEditOrigin);
						if (origin) seenOrigins.push(origin);
					}
				}),
			],
		}),
	});
	const service = new HostFileEditorService();
	const unregister = service.register('project-1', 'file-1', view);
	const origin = new HostDocumentEditOrigin('test-host', 'operation-1');

	expect(service.read('project-1', 'file-1')).toBe('中文 source $x^2$');
	expect(service.apply(
		'project-1',
		'file-1',
		'中文 source $x^2$',
		[{ from: 3, to: 9, insert: '琳修改' }],
		origin,
	)).toEqual({ status: 'updated', content: '中文 琳修改 $x^2$' });
	expect(seenOrigins).toEqual([origin]);
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$');
	view.dispatch({
		changes: {
			from: view.state.doc.length,
			insert: ' 继续输入',
		},
		userEvent: 'input.type.compose.start',
	});
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$ 继续输入');
	expect(undo(view)).toBe(true);
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$');
	expect(undo(view)).toBe(true);
	expect(view.state.doc.toString()).toBe('中文 source $x^2$');
	expect(redo(view)).toBe(true);
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$');
	expect(redo(view)).toBe(true);
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$ 继续输入');

	expect(service.apply(
		'project-1',
		'file-1',
		'stale source',
		[{ from: 0, to: 0, insert: '不应写入' }],
		new HostDocumentEditOrigin('test-host', 'operation-2'),
	)).toEqual({
		status: 'conflict',
		actualContent: '中文 琳修改 $x^2$ 继续输入',
	});
	expect(view.state.doc.toString()).toBe('中文 琳修改 $x^2$ 继续输入');

	unregister();
	expect(service.read('project-1', 'file-1')).toBeUndefined();
	expect(service.apply(
		'project-1',
		'file-1',
		'中文 琳修改 $x^2$ 继续输入',
		[{ from: 0, to: 0, insert: '关闭后' }],
		new HostDocumentEditOrigin('test-host', 'operation-3'),
	)).toEqual({ status: 'not-open' });
	view.destroy();
	parent.remove();
});


test('keeps continued typing before an external insertion at the caret', () => {
	const parent = document.createElement('div');
	document.body.append(parent);
	const initial = '// HUMAN 中文';
	const inserted = '\n\nAgent paragraph\n// AGENT';
	const view = new EditorView({ parent, state: EditorState.create({
		doc: initial, selection: { anchor: initial.length }, extensions: [history()],
	}) });
	const service = new HostFileEditorService();
	const unregister = service.register('project', 'file', view);
	try {
		expect(service.apply('project', 'file', initial,
			[{ from: initial.length, to: initial.length, insert: inserted }],
			new HostDocumentEditOrigin('test-host', 'caret-boundary'),
		)).toEqual({ status: 'updated', content: initial + inserted });
		expect(view.state.selection.main.head).toBe(initial.length);
		view.dispatch(view.state.replaceSelection('123'));
		expect(view.state.doc.toString()).toBe(initial + '123' + inserted);
	} finally {
		unregister(); view.destroy(); parent.remove();
	}
});

test('preview is scoped to the file and project and never writes or flushes the draft', () => {
	const service = new HostFileEditorService();
	const flush = jest.fn();
	const apply = jest.fn(() => '');
	const close = service.registerAdapter('book', 'intro', {
		read: () => '', flush, apply, preview: content => content + '\n',
	});
	expect(service.preview('book', 'intro', '标题')).toBe('标题\n');
	expect(service.preview('book', 'other', '标题')).toBe('标题');
	expect(service.preview('other', 'intro', '标题')).toBe('标题');
	expect(apply).not.toHaveBeenCalled();
	expect(flush).not.toHaveBeenCalled();
	close();
	expect(service.preview('book', 'intro', '标题')).toBe('标题');
});

test('background reads leave pending input alone; explicit collection flushes it', () => {
	const service = new HostFileEditorService();
	let value = 'document before formula editing';
	const flush = jest.fn(() => { value = 'document with committed formula'; });
	service.registerAdapter('project-1', 'math-file', { read: () => value, flush, apply: () => value });
	expect(service.read('project-1', 'math-file')).toBe('document before formula editing');
	expect(flush).not.toHaveBeenCalled();
	expect(service.collect('other-project')).toEqual([]);
	expect(flush).not.toHaveBeenCalled();
	expect(service.collect('project-1')).toEqual([{ fileId: 'math-file', content: 'document with committed formula' }]);
	expect(flush).toHaveBeenCalledTimes(1);
});

test('linked document selection is project scoped and never becomes an ordinary draft', () => {
	const service = new HostFileEditorService();
	const view = new EditorView({state: EditorState.create({ doc:'hello\nworld', selection: {anchor: 2, head: 8} })});
	const close = service.registerDocument('book', 'chapter', view);
	expect(service.activeEditor('other')).toBeUndefined();
	const active = service.activeEditor('book');
	expect(active?.documentId).toBe('chapter');
	expect(active?.adapter.selection?.()).toEqual({text:'llo\nwo',location:'1:3–2:3'});
	expect(service.collect('book')).toEqual([]);
	expect(service.read('book', 'chapter')).toBeUndefined();
	view.dispatch({selection:{anchor:1}});
	expect(active?.adapter.selection?.()).toBeUndefined();
	close();
	expect(service.activeEditor('book')).toBeUndefined();
	view.destroy();
});
