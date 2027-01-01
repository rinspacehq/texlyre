// extras/viewers/milkdown/MilkdownViewer.tsx
import type React from 'react';
import { createPortal } from 'react-dom';
import { mobileEditorSlot } from '../../themes/shared/mobileEditorSlot';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { editorViewCtx, parserCtx, serializerCtx, type Editor } from '@milkdown/kit/core';
import { appLaunch } from '../../workspace/rinspace/RinspaceAppEntry';
import { trackWritingPosition } from './AppReadingPosition';
import { markdownSelection } from './markdownSelection';
import { articleVisualHeadings, limitSectionDepth } from './authorHeadings';
import { createHeadingInputRule } from '@rinspacehq/markdown-writer';
import '@milkdown/crepe/theme/common/style.css';
import 'katex/dist/katex.min.css';

import { t } from '@/i18n';
import { pluginRegistry } from '@/plugins/PluginRegistry';
import {
	DownloadIcon,
	SaveIcon,
	CopyIcon,
	ToolbarShowIcon,
	EditingViewIcon,
	EditFileIcon,
	ToolbarCodeInlineIcon,
} from '@/components/common/Icons';
import {
	PluginControlGroup,
	PluginHeader,
} from '@/components/common/PluginHeader';
import { usePluginFileInfo } from '@/hooks/usePluginFileInfo';
import { useSettings } from '@/hooks/useSettings';
import { useProperties } from '@/hooks/useProperties';
import type { ViewerProps } from '@/plugins/PluginInterface';
import { autoSaveKey, autoSaveService } from '@/services/AutoSaveService';
import { fileStoreService } from '@/services/FileStoreService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { EditorDraftService, editorDraftService } from '@/services/EditorDraftService';
import { formatFileSize } from '@/utils/fileUtils';
import { copyCleanTextToClipboard } from '@/utils/clipboardUtils';
import type { HighlightTheme } from '@/types/editor';
import MilkdownEditor from './MilkdownEditor';
import MilkdownTextPane from './MilkdownTextPane';
import { createImageResolver } from './imageResolver';
import { createMilkdownPasteHandler } from './toolbar/pasteUpload';
import { getEnabledMilkdownPluginIds } from './settings';
import { PLUGIN_NAME, PLUGIN_VERSION } from './MilkdownViewerPlugin';
import { applyMarkdownHostEdits, readMarkdown } from './milkdownSetup';
import './styles.css';
import { linkNavigationService } from '@/services/LinkNavigationService';
import MarkdownBookPanel from './MarkdownBookPanel';
import { readMarkdownBook } from './MarkdownBookFiles';
import { createNamedLogger } from '@/logging';
const moduleLog = createNamedLogger('MilkdownViewer');

const MAX_SAFE_MARKDOWN_BYTES = 20 * 1024 * 1024;

const decodeContent = (content: string | ArrayBuffer): string =>
	content instanceof ArrayBuffer
		? new TextDecoder('utf-8', { fatal: false }).decode(content)
		: content;

const looksBinary = (content: ArrayBuffer): boolean => {
	const bytes = new Uint8Array(content, 0, Math.min(content.byteLength, 4096));
	if (!bytes.length) return false;

	let suspicious = 0;

	for (const byte of bytes) {
		const isText =
			byte === 9 ||
			byte === 10 ||
			byte === 13 ||
			(byte >= 32 && byte <= 126) ||
			byte >= 128;

		if (!isText || byte === 0) suspicious += 1;
	}

	return suspicious / bytes.length > 0.1;
};

const isProbablyStaleLargeContent = (content: string | ArrayBuffer): boolean =>
	content instanceof ArrayBuffer &&
	(content.byteLength > MAX_SAFE_MARKDOWN_BYTES || looksBinary(content));

const MilkdownDocumentViewer: React.FC<ViewerProps> = ({
	content,
	fileName,
	fileId,
}) => {
	const { getSetting } = useSettings();
	const { getProperty, setProperty, registerProperty } = useProperties();
	const fileInfo = usePluginFileInfo(fileId, fileName);
	const projectId = fileStoreService.getCurrentProjectId();
	const identity = useMemo(
		() => projectId && fileId ? { projectId, fileId } : null,
		[projectId, fileId],
	);
	const draftKeyRef = useRef<string | null>(null);

	const host = pluginRegistry.getWorkspaceExtensions().host?.getCurrentContext?.();
	const appDocument = host?.mode === 'managed' && host.binding.workspaceId === projectId &&
		window === window.top && 'ReactNativeWebView' in window &&
		Boolean(appLaunch(window.location, host.binding.repositoryFullName || ''));
	const [markdown, setMarkdown] = useState('');
	const [viewMode, setViewMode] = useState<'visual' | 'text'>(() => {
		if (appDocument) return 'visual';
		const saved = getProperty('milkdown-default-view', { scope: 'global' });
		return saved === 'text' ? 'text' : 'visual';
	});
	const [showToolbar, setShowToolbar] = useState(() => {
		const saved = getProperty('toolbar-visible', { scope: 'global' });
		return typeof saved === 'boolean' ? saved : true;
	});
	const [isSaving, setIsSaving] = useState(false);
	const [isLoadingContent, setIsLoadingContent] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [roleScope, setRoleScope] = useState<{
		identity: typeof identity; bookCatalog: boolean; titledDocument: boolean;
	} | null>(null);
	const managedNonBook = host?.mode === 'managed' && host.binding.workspaceId === projectId &&
		!host.binding.repositoryFullName?.startsWith('b/');
	const filePath = (fileInfo.filePath || `/${fileName}`).replace(/^\//, '');
	const roleReady = managedNonBook || !projectId || roleScope?.identity === identity;
	const bookCatalog = Boolean(!managedNonBook && identity && roleScope?.identity === identity && roleScope.bookCatalog);
	const titledDocument = managedNonBook
		? Boolean(host.binding.repositoryFullName?.startsWith('a/') && filePath === 'main.md')
		: roleScope?.identity === identity && roleScope.titledDocument;
	useEffect(() => {
		if (managedNonBook || !projectId) return;
		let active = true;
		void readMarkdownBook().then(snapshot => {
			if (active) setRoleScope({ identity, bookCatalog: filePath === 'main.md',
				titledDocument: snapshot.catalog.chapters.some(chapter => chapter.path === filePath) });
		}).catch(() => {
			if (active) setRoleScope({ identity, bookCatalog: false, titledDocument: false });
		});
		return () => { active = false; };
	}, [identity, managedNonBook, filePath, projectId]);

	const markdownRef = useRef('');
	const milkdownEditorRef = useRef<Editor | null>(null);
	const flushVisualRef = useRef<(() => string) | undefined>(undefined);
	const getTextContentRef = useRef<() => string | undefined>(() => undefined);
	const filePathRef = useRef(fileInfo.filePath || `/${fileName}`);
	const propertiesRegistered = useRef(false);
	const unregisterHostEditorRef = useRef<(() => void) | null>(null);

	const autoSaveEnabled =
		(getSetting('editor-auto-save-enable')?.value as boolean) ?? false;
	const autoSaveDelay =
		(getSetting('editor-auto-save-delay')?.value as number) ?? 2000;

	const autoSaveRef = useRef<(() => void) | null>(null);

	const enabledPluginIds = useMemo(
		() => getEnabledMilkdownPluginIds(getSetting),
		[getSetting],
	);

	const textDirection =
		(getSetting('milkdown-text-direction')?.value as 'auto' | 'ltr' | 'rtl') ??
		'auto';
	const highlightTheme =
		(getSetting('editor-theme-highlights')?.value as HighlightTheme) ?? 'auto';

	/* biome-ignore lint/correctness/useExhaustiveDependencies: One-time registration guarded by ref. */
	useEffect(() => {
		if (propertiesRegistered.current) return;
		propertiesRegistered.current = true;

		// const currentProjectId = sessionStorage.getItem('currentProjectId');

		registerProperty({
			id: 'milkdown-default-view',
			category: 'Viewers',
			subcategory: 'Markdown Editor',
			defaultValue: 'visual',
		});
		// registerProperty({
		// 	id: 'milkdown-toolbar-visible',
		// 	category: 'Viewers',
		// 	subcategory: 'Markdown Editor',
		// 	defaultValue: true,
		// });
	}, [registerProperty]);

	useEffect(() => {
		filePathRef.current = fileInfo.filePath || `/${fileName}`;
	}, [fileInfo.filePath, fileName]);

	const currentFilePath = fileInfo.filePath || `/${fileName}`;
	const imageResolver = useMemo(
		() => createImageResolver(() => currentFilePath),
		[currentFilePath],
	);

	const milkdownPlugins = useMemo(
		() =>
			[...(enabledPluginIds.has('image-resolver') ? [imageResolver.plugin] : []),
				...(titledDocument ? [createHeadingInputRule(managedNonBook ? 'external' : 'first-block'), limitSectionDepth] : []),
				...(managedNonBook && titledDocument ? [articleVisualHeadings] : [])],
		[imageResolver, enabledPluginIds, titledDocument, managedNonBook],
	);

	const handlePaste = useMemo(
		() => createMilkdownPasteHandler(fileId),
		[fileId],
	);

	const handleMilkdownReady = useCallback(
		(editor: Editor, flush?: () => string) => {
			milkdownEditorRef.current = editor;
			flushVisualRef.current = flush;
			unregisterHostEditorRef.current?.();
			unregisterHostEditorRef.current = null;
			const projectId = fileStoreService.getCurrentProjectId();
			if (!projectId || !fileId) return;

			const unregister = hostFileEditorService.registerAdapter(
				projectId,
				fileId,
				{
					element: editor.action(ctx => ctx.get(editorViewCtx).dom),
					focus: () => editor.action(ctx => ctx.get(editorViewCtx).focus()),
					selection: () => editor.action(ctx =>
						markdownSelection(ctx.get(editorViewCtx).state, ctx.get(serializerCtx))),
					flush: () => { flush?.(); },
					read: () => {
						let current = '';
						editor.action((ctx) => {
							current = readMarkdown(ctx);
						});
						return current;
					},
					preview: content => editor.action(ctx => {
						const doc = ctx.get(parserCtx)(content);
						if (!doc) throw new Error('Milkdown could not parse the host edit');
						return ctx.get(serializerCtx)(doc);
					}),
					apply: (edits, origin) => {
						let updated = '';
						editor.action((ctx) => {
							updated = applyMarkdownHostEdits(ctx, edits, origin);
						});
						return updated;
					},
				},
			);
			const context = pluginRegistry.getWorkspaceExtensions().host?.getCurrentContext?.();
			const writing = context?.mode === 'managed' && context.binding.workspaceId === projectId &&
				'ReactNativeWebView' in window && appLaunch(window.location, context.binding.repositoryFullName || '');
			const stop = writing ? trackWritingPosition(editor.action(ctx => ctx.get(editorViewCtx)), projectId, fileId) : undefined;
			unregisterHostEditorRef.current = () => { stop?.(); unregister(); };
		},
		[fileId],
	);

	useEffect(() => {
		if (viewMode === 'visual' && !bookCatalog) return;
		milkdownEditorRef.current = null;
		flushVisualRef.current = undefined;
		unregisterHostEditorRef.current?.();
		unregisterHostEditorRef.current = null;
	}, [viewMode, bookCatalog]);

	useEffect(
		() => () => {
			milkdownEditorRef.current = null;
			unregisterHostEditorRef.current?.();
			unregisterHostEditorRef.current = null;
		},
		[fileId],
	);

	useEffect(() => {
		return () => imageResolver.dispose();
	}, [imageResolver]);

	/* eslint-disable react-hooks/set-state-in-effect -- FileStore bytes are an external source; the mounted editor must synchronize replacements and loading state. */
	useEffect(() => {
		if (isProbablyStaleLargeContent(content)) {
			setIsLoadingContent(true);
			return;
		}

		const incoming = decodeContent(content);
		const draftKey = identity ? EditorDraftService.key(identity) : null;
		const opened = identity
			? editorDraftService.open(identity, incoming, draftKeyRef.current === draftKey)
			: null;
		draftKeyRef.current = draftKey;
		const text = opened?.draft.document.toString() ?? incoming;

		setMarkdown(text);
		markdownRef.current = text;
		setIsLoadingContent(false);
		setError(opened?.sourceConflict
			? t('The file changed outside this editor. Your unsaved draft has been retained.')
			: null);
	}, [content, identity]);
	/* eslint-enable react-hooks/set-state-in-effect */

	const handleChange = useCallback((md: string) => {
		if (identity) editorDraftService.recordText(identity, md);
		setMarkdown(md);
		markdownRef.current = md;
	}, [identity, setMarkdown]);

	const getCurrentContent = useCallback(() => {
		if (viewMode === 'text') {
			return getTextContentRef.current() ?? markdownRef.current;
		}
		const editor = milkdownEditorRef.current;
		if (!editor) return markdownRef.current;
		let current = markdownRef.current;
		editor.action((ctx) => {
			current = readMarkdown(ctx);
		});
		return current;
	}, [viewMode]);

	const switchView = (next: 'visual' | 'text') => {
		if (next === viewMode) return;

		if (viewMode === 'text') {
			const current = getTextContentRef.current();

			if (current !== undefined) handleChange(current);
		} else {
			handleChange(flushVisualRef.current?.() ?? getCurrentContent());
		}

		setViewMode(next);
		if (!appDocument) setProperty('milkdown-default-view', next, {
			scope: 'global',
		});
	};

	const openMobileView = (next: 'visual' | 'text') => {
		switchView(next);
		document.dispatchEvent(new CustomEvent('texlyre-mobile-view-request', { detail: { view: 'editor' } }));
	};

	const toggleToolbar = () => {
		const next = !showToolbar;
		setShowToolbar(next);
		setProperty('toolbar-visible', next, {
			scope: 'global',
		});
	};

	const persistContent = useCallback(async (text: string) => {
		if (!identity || fileStoreService.getCurrentProjectId() !== identity.projectId)
			throw new Error(t('The file was not saved in browser storage'));
		const file = await fileStoreService.updateFileContent(
			identity.fileId, new TextEncoder().encode(text).buffer,
		);
		if (!file) throw new Error(t('The file was not saved in browser storage'));
		editorDraftService.markSaved(identity, text);
	}, [identity]);

	const handleSave = useCallback(async () => {
		if (!identity) return;

		setIsSaving(true);
		setError(null);

		try {
			const text = viewMode === 'visual' ? flushVisualRef.current?.() ?? getCurrentContent() : getCurrentContent();
			editorDraftService.recordText(identity, text);
			await autoSaveService.saveNow(autoSaveKey(identity.projectId, identity.fileId),
				text, (_key, value) => persistContent(value));
		} catch (err) {
			moduleLog.error('Error saving Markdown file:', err);

			setError(
				t('Failed to save file: {error}', {
					error: err instanceof Error ? err.message : t('Unknown error'),
				}),
			);
		} finally {
			setIsSaving(false);
		}
	}, [identity, viewMode, getCurrentContent, persistContent, setIsSaving, setError]);

	const handleExport = () => {
		const url = URL.createObjectURL(
			new Blob([getCurrentContent()], {
				type: 'text/markdown;charset=utf-8',
			}),
		);

		const a = document.createElement('a');
		a.href = url;
		a.download = `${fileName.replace(/\.(md|markdown)$/i, '')}.md`;

		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);

		URL.revokeObjectURL(url);
	};

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.ctrlKey && event.key === 's' && viewMode === 'visual') {
				event.preventDefault();
				handleSave();
			}
		};

		document.addEventListener('keydown', handleKeyDown);

		return () => document.removeEventListener('keydown', handleKeyDown);
	}, [viewMode, handleSave]);

	useEffect(() => {
		if (!identity || viewMode !== 'visual' || isLoadingContent) return;
		const saveKey = autoSaveKey(identity.projectId, identity.fileId);

		autoSaveRef.current = autoSaveService.createAutoSaver(
			saveKey,
			() => getCurrentContent(),
			{
				enabled: autoSaveEnabled,
				delay: autoSaveDelay,
				onSave: (_saveKey, content) => persistContent(content),
				isCurrent: (content) => editorDraftService.peek(identity)?.document.toString() === content,
				onError: (error) => setError(error.message),
			},
		);

		return () => {
			autoSaveService.clearAutoSaver(saveKey);
			autoSaveRef.current = null;
		};
	}, [identity, viewMode, isLoadingContent, autoSaveEnabled, autoSaveDelay, getCurrentContent, persistContent]);

	/* biome-ignore lint/correctness/useExhaustiveDependencies: markdown is the change trigger and not read in body. */
	useEffect(() => {
		if (identity && editorDraftService.peek(identity)?.dirty) autoSaveRef.current?.();
	}, [markdown, identity]);

	const tooltipInfo = [
		t('MIME Type: {mimeType}', {
			mimeType: fileInfo.mimeType || 'text/markdown',
		}),
		t('Size: {size}', {
			size: formatFileSize(fileInfo.fileSize),
		}),
	];

	const headerControls = (
		<>
			{!managedNonBook && titledDocument && <button type="button" className="button rin-chapter-index"
				onClick={() => void linkNavigationService.navigate({ type: 'file', value: '/main.md', from: 0, to: 0, fileType: 'markdown' })}>
				{t('Book chapters')}
			</button>}
			<PluginControlGroup>
				<button
					type='button'
					className={showToolbar ? 'active' : ''}
					onClick={toggleToolbar}
					title={showToolbar ? t('Hide Toolbar') : t('Show Toolbar')}
				>
					<ToolbarShowIcon />
				</button>
				<button
					type='button'
					className={viewMode === 'text' ? 'active' : ''}
					onClick={() => switchView(viewMode === 'visual' ? 'text' : 'visual')}
					title={t('Switch to {viewMode}', {
						viewMode: viewMode === 'visual' ? t('Text View') : t('Visual View'),
					})}
				>
					<EditingViewIcon />
				</button>
			</PluginControlGroup>

			<PluginControlGroup>
				{fileId && (
					<button
						type='button'
						onClick={() => {
							if (viewMode === 'text') {
								document.dispatchEvent(
									new CustomEvent('trigger-save', {
										detail: { fileId, isFile: true },
									}),
								);
							} else {
								handleSave();
							}
						}}
						title={t('Save File (Ctrl+S)')}
						disabled={isSaving || isLoadingContent}
					>
						<SaveIcon />
					</button>
				)}
				<button
					type='button'
					onClick={() => copyCleanTextToClipboard(getCurrentContent())}
					title={t('Copy Text')}
					disabled={isLoadingContent}
				>
					<CopyIcon />
				</button>

				<button
					type='button'
					onClick={handleExport}
					title={t('Download Markdown')}
					disabled={isLoadingContent}
				>
					<DownloadIcon />
				</button>
			</PluginControlGroup>
		</>
	);

	return (
		<div className='ui-viewer' data-surface='secondary'>
			{appDocument && roleReady && !isLoadingContent && createPortal(<>
				<button type="button" className="mobile-nav-button rin-markdown-view" aria-pressed={viewMode === 'visual'}
					onClick={() => openMobileView('visual')}>
					<EditFileIcon /><span>{t('Edit')}</span>
				</button>
				<button type="button" className="mobile-nav-button rin-markdown-view" aria-pressed={viewMode === 'text'}
					onClick={() => openMobileView('text')}>
					<ToolbarCodeInlineIcon /><span>{t('Source Code')}</span>
				</button>
			</>, mobileEditorSlot())}
			<PluginHeader
				fileName={fileInfo.fileName}
				filePath={fileInfo.filePath}
				pluginName={PLUGIN_NAME}
				pluginVersion={PLUGIN_VERSION}
				tooltipInfo={tooltipInfo}
				controls={headerControls}
			/>

			<div className='ui-viewer-content' data-layout='fill'>
				{error && (
					<div className='ui-message' data-tone='error' data-spacing='inset'>
						{error}
					</div>
				)}

				{isLoadingContent || !roleReady ? (
					<div className='ui-message' data-spacing='inset'>
						{t('Loading Markdown…')}
					</div>
				) : viewMode === 'visual' && bookCatalog && projectId ? (
					<MarkdownBookPanel projectId={projectId} />
				) : viewMode === 'visual' ? (
					<div className='milkdown-visual-pane'>
						<MilkdownEditor
							appDocument={appDocument}
							key={`visual-${fileId ?? fileName}-${highlightTheme}`}
							markdown={markdown}
							onReady={handleMilkdownReady}
							editable={true}
							onChange={handleChange}
							restrictHeadings={Boolean(titledDocument)}
							plugins={milkdownPlugins}
							syncExternalChanges={true}
							showToolbar={showToolbar}
							enabledPlugins={enabledPluginIds}
							onPaste={handlePaste}
							getCurrentFilePath={() => filePathRef.current}
							textDirection={textDirection}
							highlightTheme={highlightTheme}
						/>
					</div>
				) : (
					<MilkdownTextPane
						articleBody={Boolean(managedNonBook && titledDocument)}
						restrictHeadings={Boolean(titledDocument)}
						key={`text-${fileId ?? fileName}`}
						docUrl={projectId || ''}
						documentId={`${fileName}-markdown-editor`}
						isDocumentSelected={true}
						markdown={markdown}
						onChange={handleChange}
						fileName={fileName}
						fileId={fileId}
						isEditingFile={true}
						showToolbar={showToolbar}
						registerView={(getContent) => {
							getTextContentRef.current = getContent;
						}}
					/>
				)}
			</div>
		</div>
	);
};

// A file switch must not mount a new editor with the previous file's state.
// Key the entire document owner, including draft identity, save closures and
// editor refs, rather than only the inner CodeMirror/ProseMirror component.
const MilkdownViewer: React.FC<ViewerProps> = (props) => (
	<MilkdownDocumentViewer
		key={`${fileStoreService.getCurrentProjectId() ?? ''}:${props.fileId ?? props.fileName}`}
		{...props}
	/>
);

export default MilkdownViewer;
