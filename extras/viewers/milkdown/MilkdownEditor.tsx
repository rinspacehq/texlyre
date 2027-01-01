// SPDX-License-Identifier: AGPL-3.0-or-later
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MilkdownProvider } from '@milkdown/react';
import { editorViewCtx, editorViewOptionsCtx, remarkStringifyOptionsCtx, type Editor } from '@milkdown/kit/core';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { EditorView } from '@milkdown/kit/prose/view';
import { codeBlockConfig } from '@milkdown/kit/component/code-block';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { DocumentEditor, type DocumentEditorHandle } from '@rinspacehq/markdown-writer/document';
import '@rinspacehq/markdown-writer/writer.css';

import { t } from '@/i18n';
import { projectImageAttributes } from './plugins/imageAttributes';
import type { HighlightTheme } from '@/types/editor';
import { resolveHighlightTheme } from '@/extensions/codemirror/HighlightThemeExtension';
import { createLinkClickHandler } from './linkClick';
import { frontmatterSchema, remarkFrontmatterPlugin } from './plugins/frontmatter';
import LegacyMilkdownEditor from './LegacyMilkdownEditor';
import MilkdownToolbar from './toolbar/MilkdownToolbar';
import { AppInlineMath, type InlineTarget } from './toolbar/AppInlineMath';
import QuiverProjectEditor from './QuiverProjectEditor';

interface Props {
	markdown: string;
	appDocument?: boolean;
	editable: boolean;
	onChange(markdown: string): void;
	onReady?(editor: Editor, flush?: () => string): void;
	plugins?: MilkdownPlugin[];
	showToolbar?: boolean;
	syncExternalChanges?: boolean;
	onPaste?(view: EditorView, event: ClipboardEvent): boolean;
	restrictHeadings?: boolean;
	getCurrentFilePath: () => string;
	enabledPlugins?: Set<string>;
	textDirection?: 'auto' | 'ltr' | 'rtl';
	highlightTheme?: HighlightTheme;
}

const SharedFileEditor: React.FC<Props> = props => {
	const handle = useRef<DocumentEditorHandle>(null);
	const root = useRef<HTMLDivElement>(null);
	const current = useRef(props);
	useLayoutEffect(() => { current.current = props; }, [props]);
	const [editor, setEditor] = useState<Editor>();
	const [inline, setInline] = useState<InlineTarget>();
	// Focus collapses the mobile bars. Keep the formula under the finger until
	// click, otherwise the browser retargets the tap to the following paragraph.
	const editFormula = (event: React.MouseEvent) => {
		if (!editor || !props.editable || !(event.target instanceof Element)) return;
		const math = event.target.closest('span[data-type="math_inline"]');
		if (!math) return;
		if (event.type === 'mousedown') {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		editor.action(ctx => {
			const view = ctx.get(editorViewCtx);
			if (!view.dom.contains(math) || view.composing) return;
			const pos = view.posAtDOM(math, 0);
			const at = [pos, pos - 1, pos + 1].find(index => index >= 0 && index < view.state.doc.content.size &&
				view.state.doc.nodeAt(index)?.type.name === 'math_inline' && view.nodeDOM(index) === math);
			if (at === undefined) return;
			event.preventDefault();
			event.stopPropagation();
			setInline({ view, at });
		});
	};
	const [error, setError] = useState('');
	const configure = useCallback((crepe: Parameters<NonNullable<React.ComponentProps<typeof DocumentEditor>['configure']>>[0]) => {
		crepe.editor.use(remarkFrontmatterPlugin).use(frontmatterSchema).use(projectImageAttributes);
		for (const plugin of current.current.plugins ?? []) crepe.editor.use(plugin);
		crepe.editor.config(ctx => {
			ctx.update(codeBlockConfig.key, previous => ({
				...previous,
				extensions: [...(previous.extensions ?? []), current.current.highlightTheme
					? resolveHighlightTheme(current.current.highlightTheme) : syntaxHighlighting(defaultHighlightStyle)],
			}));
			ctx.update(remarkStringifyOptionsCtx, previous => ({ ...previous, bullet: '-' as const, listItemIndent: 'one' as const, setext: false }));
			ctx.update(editorViewOptionsCtx, previous => ({
				...previous,
				attributes: { ...previous.attributes, class: 'texlyre-milkdown' },
				handleClick: createLinkClickHandler(() => current.current.getCurrentFilePath()),
			}));
		});
	}, []);
	useEffect(() => {
		const element = root.current;
		if (!element || !editor) return;
		const paste = (event: ClipboardEvent) => {
			if (!current.current.editable) return;
			const handled = editor.action(ctx => current.current.onPaste?.(ctx.get(editorViewCtx), event));
			if (handled) { event.preventDefault(); event.stopImmediatePropagation(); }
		};
		element.addEventListener('paste', paste, true);
		return () => element.removeEventListener('paste', paste, true);
	}, [editor]);
	return <MilkdownProvider>
		<div ref={root} className='milkdown-editor-shell rinspace-document-editor'
			dir={props.textDirection === 'auto' ? undefined : props.textDirection}
			onMouseDownCapture={props.appDocument ? editFormula : undefined}
			onClickCapture={props.appDocument ? editFormula : undefined}>
			{props.showToolbar !== false && <div className='rinspace-document-toolbar'><MilkdownToolbar onInlineMath={props.appDocument ? view => setInline({ view }) : undefined} restrictHeadings={props.restrictHeadings}
				editor={editor}
				getCurrentFilePath={props.getCurrentFilePath}
				onDisplayMath={() => handle.current?.insertDisplayMath()}
			/><QuiverProjectEditor editor={props.editable ? editor : undefined} getCurrentFilePath={props.getCurrentFilePath} /></div>}
			<DocumentEditor
				ref={handle}
				markdown={props.markdown}
				readOnly={!props.editable}
				showToolbar={false}
				onChange={props.onChange}
				onError={cause => setError(cause instanceof Error ? cause.message : t('Markdown editor is unavailable'))}
				configure={configure}
				onReady={value => {
					setEditor(value);
					current.current.onReady?.(value, () => {
						if (value.action(ctx => ctx.get(editorViewCtx).composing))
							throw new Error(t('Finish text composition before saving or applying external edits.'));
						return handle.current?.flush() ?? current.current.markdown;
					});
				}}
				labels={{ math: t('Display Math'), mathEditor: t('Edit formula'), done: t('Done'), inlineEditor: t('Inline Math'), save: t('Save'), cancel: t('Cancel') }}
			/>
			{inline && <AppInlineMath {...inline} onClose={() => setInline(undefined)} />}
			{error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
		</div>
	</MilkdownProvider>;
};

const MilkdownEditor: React.FC<Props> = props => {
	// Explicit upstream feature opt-outs keep their existing implementation.
	const features = props.enabledPlugins;
	if (features && ['math-inline', 'gfm', 'code-block', 'table-block', 'link-tooltip'].some(id => !features.has(id)))
		return <LegacyMilkdownEditor {...props} />;
	return <SharedFileEditor {...props} />;
};
export default MilkdownEditor;
