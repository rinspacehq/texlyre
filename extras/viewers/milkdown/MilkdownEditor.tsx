// SPDX-License-Identifier: AGPL-3.0-or-later
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { imageBlock } from '@milkdown/crepe/feature/image-block';
import { MilkdownProvider } from '@milkdown/react';
import { editorViewCtx, editorViewOptionsCtx, remarkStringifyOptionsCtx, type Editor } from '@milkdown/kit/core';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { EditorView } from '@milkdown/kit/prose/view';
import { codeBlockConfig } from '@milkdown/kit/component/code-block';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { DocumentEditor, type DocumentEditorHandle } from '@rinspacehq/markdown-writer/document';
import '@rinspacehq/markdown-writer/writer.css';

import { t } from '@/i18n';
import { fileStoreService } from '@/services/FileStoreService';
import { getRelativePath } from '@/utils/fileUtils';
import { createImageResolver } from './imageResolver';
import { projectImageAttributes } from './plugins/imageAttributes';
import type { HighlightTheme } from '@/types/editor';
import { resolveHighlightTheme } from '@/extensions/codemirror/HighlightThemeExtension';
import { createLinkClickHandler } from './linkClick';
import { frontmatterSchema, remarkFrontmatterPlugin } from './plugins/frontmatter';
import LegacyMilkdownEditor from './LegacyMilkdownEditor';
import MilkdownToolbar from './toolbar/MilkdownToolbar';
import QuiverProjectEditor from './QuiverProjectEditor';

interface Props {
	markdown: string;
	editable: boolean;
	onChange(markdown: string): void;
	onReady?(editor: Editor, flush?: () => string): void;
	plugins?: MilkdownPlugin[];
	showToolbar?: boolean;
	syncExternalChanges?: boolean;
	onPaste?(view: EditorView, event: ClipboardEvent): boolean;
	getCurrentFilePath(): string;
	enabledPlugins?: Set<string>;
	textDirection?: 'auto' | 'ltr' | 'rtl';
	highlightTheme?: HighlightTheme;
}

const SharedFileEditor: React.FC<Props> = props => {
	const handle = useRef<DocumentEditorHandle>(null);
	const root = useRef<HTMLDivElement>(null);
	const current = useRef(props);
	useLayoutEffect(() => { current.current = props; }, [props]);
	const [images] = useState(() => createImageResolver(props.getCurrentFilePath));
	useEffect(() => () => images.dispose(), [images]);
	const [editor, setEditor] = useState<Editor>();
	const [error, setError] = useState('');
	const configure = useCallback((crepe: Parameters<NonNullable<React.ComponentProps<typeof DocumentEditor>['configure']>>[0]) => {
		crepe.addFeature(imageBlock, {
			proxyDomURL: images.resolve,
			onUpload: async file => {
				const projectId = fileStoreService.getCurrentProjectId();
				const path = current.current.getCurrentFilePath();
				if (!projectId || !current.current.editable || !file.type.startsWith('image/'))
					throw new Error(t('The file was not saved in browser storage'));
				const content = await file.arrayBuffer();
				if (fileStoreService.getCurrentProjectId() !== projectId || !current.current.editable ||
					current.current.getCurrentFilePath() !== path) throw new Error(t('Workspace changed'));
				const id = crypto.randomUUID();
				const extension = file.name.match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] || '';
				const assetPath = `/assets/images/${id}${extension}`;
				const result = await fileStoreService.createFileIfAbsent({ id, path: assetPath,
					name: assetPath.split('/').pop()!, type: 'file', content, isBinary: true,
					mimeType: file.type, size: file.size, lastModified: Date.now() });
				if (result.status !== 'created' || fileStoreService.getCurrentProjectId() !== projectId)
					throw new Error(t('Workspace changed'));
				return getRelativePath(path, assetPath);
			},
		});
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
	}, [images]);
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
		<div ref={root} className='milkdown-editor-shell rinspace-document-editor' dir={props.textDirection === 'auto' ? undefined : props.textDirection}>
			{props.showToolbar !== false && <div className='rinspace-document-toolbar'><MilkdownToolbar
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
