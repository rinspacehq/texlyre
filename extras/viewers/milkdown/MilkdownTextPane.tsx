// extras/viewers/milkdown/MilkdownTextPane.tsx
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { EditorView } from '@codemirror/view';

import PluginToolbar, {
	type ToolbarEntry,
} from '@/components/common/PluginToolbar';
import { useEditorView } from '@/hooks/editor/useEditorView';

import { articleSourceHeadings } from './articleSourceHeadings';

const SOURCE_PRIORITY = [
	'markdown-bold', 'markdown-italic', 'markdown-heading2',
	'markdown-heading3', 'markdown-bullet-list', 'markdown-link',
];

const EMPTY_TOOLBAR_ITEMS: ToolbarEntry[] = [];

const noopUpdate = () => {};

interface MilkdownTextPaneProps {
	docUrl: string;
	documentId: string;
	isDocumentSelected: boolean;
	markdown: string;
	onChange: (markdown: string) => void;
	fileName: string;
	fileId?: string;
	isEditingFile: boolean;
	updateComments?: (content: string) => void;
	registerView?: (getContent: () => string | undefined) => void;
	showToolbar?: boolean;
	restrictHeadings?: boolean;
	articleBody?: boolean;
}

const MilkdownTextPane: React.FC<MilkdownTextPaneProps> = ({
	docUrl,
	documentId,
	isDocumentSelected,
	markdown,
	onChange,
	fileName,
	fileId,
	isEditingFile,
	updateComments,
	registerView,
	showToolbar = true,
	restrictHeadings = false,
	articleBody = false,
}) => {
	const editorRef = useRef<HTMLDivElement>(null);

	const { viewRef, showSaveIndicator, toolbarController } = useEditorView(
		editorRef,
		docUrl,
		documentId,
		isDocumentSelected,
		markdown,
		onChange,
		updateComments || noopUpdate,
		isEditingFile,
		false,
		fileName,
		fileId,
		false,
		showToolbar,
		false,
		articleBody ? articleSourceHeadings : undefined,
	);

	const toolbarItems = useSyncExternalStore(
		useCallback(
			(cb) => toolbarController?.subscribe(cb) ?? (() => {}),
			[toolbarController],
		),
		() => toolbarController?.getItems() ?? EMPTY_TOOLBAR_ITEMS,
	);

	const entries = useMemo(() => restrictHeadings
		? toolbarItems.filter(item => 'type' in item || item.key !== 'markdown-heading1')
		: toolbarItems, [toolbarItems, restrictHeadings]);

	useEffect(() => {
		registerView?.(
			() => (viewRef.current as EditorView | null)?.state.doc.toString(),
		);
		return () => registerView?.(() => undefined);
	}, [registerView, viewRef]);

	return (
		<div className='editor-wrapper' style={{ flex: 1, position: 'relative' }}>
			{showToolbar && toolbarController && (
				<PluginToolbar
					items={entries}
					priorityKeys={SOURCE_PRIORITY}
					onRun={(key) => toolbarController.run(key)}
				/>
			)}

			<div ref={editorRef} className='codemirror-editor-container' />

			{showSaveIndicator && (
				<div
					className='ui-message'
					data-role='save-indicator'
					data-tone='success'
					data-density='compact'
				>
					<span>Saved</span>
				</div>
			)}
		</div>
	);
};

export default MilkdownTextPane;
