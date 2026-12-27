// SPDX-License-Identifier: AGPL-3.0-or-later
import { editorViewCtx, serializerCtx } from '@milkdown/kit/core';
import { TextSelection } from '@milkdown/kit/prose/state';
import { createWriterEditor } from '@rinspacehq/markdown-writer/writer';
import { EditorView } from '@codemirror/view';
import { HostFileEditorService } from '../../../src/services/HostFileEditorService';
import { markdownSelection } from '../../../extras/viewers/milkdown/markdownSelection';

window.replay = (async () => {
	const root = document.createElement('div');
	document.body.append(root);
	const writer = createWriterEditor({
		root, documentMode: true, showToolbar: false, headingOptions: [], openMath: () => {},
		defaultValue: '## 内容重复\n\n第一处文字。\n\n第二处文字。🌿 **例子**\n\n下段说明。',
	});
	const editor = await writer.editor.create();
	try {
		return editor.action(ctx => {
			const view = ctx.get(editorViewCtx);
			const serializer = ctx.get(serializerCtx);
			const source = serializer(view.state.doc);
			const code = new EditorView({ parent: document.body, doc: source });
			const host = new HostFileEditorService();
			const unregister = host.register('project','file',code);
			try {
				const positions=[];
				view.state.doc.descendants((node,pos) => {
					if (!node.isText) return;
					for (const match of node.text.matchAll(/内容|文字|例子|下段/g)) {
						positions.push({pos:pos+match.index, value:match[0]});
					}
				});
				let matched = 0;
				for (const [i,j] of [[0,0],[1,1],[2,2],[3,3],[4,4],[1,2],[2,4]]) {
					const from=positions[i], to=positions[j];
					const sourceFrom=i===2 ? source.lastIndexOf(from.value) : source.indexOf(from.value);
					const sourceTo=(j===2 ? source.lastIndexOf(to.value) : source.indexOf(to.value))+to.value.length;
					code.dispatch({selection:{anchor:sourceFrom,head:sourceTo}});
					const expected=host.activeEditor('project').adapter.selection();
					view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,from.pos,to.pos+to.value.length)));
					const selected=view.state;
					const actual=markdownSelection(selected,serializer);
					if (actual?.text===expected.text && actual?.location===expected.location &&
						view.state===selected && serializer(selected.doc)===source) matched++;
				}
				return {matched,total:7};
			} finally {
				unregister();
				code.destroy();
			}
		});
	} finally {
		await editor.destroy();
		root.remove();
	}
})();
