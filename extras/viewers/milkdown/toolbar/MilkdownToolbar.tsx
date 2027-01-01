// extras/viewers/milkdown/toolbar/MilkdownToolbar.tsx
import type React from 'react';
import { useMemo } from 'react';
import type { EditorView } from '@milkdown/kit/prose/view';
import { useInstance } from '@milkdown/react';
import { editorViewCtx, type Editor } from '@milkdown/kit/core';

import { t } from '@/i18n';
import PluginToolbar, {
	type ToolbarEntry,
} from '@/components/common/PluginToolbar';
import { milkdownToolbarItems } from './milkdownItems';
import { isToolbarButton } from './types';
import { createNamedLogger } from '@/logging';
const VISUAL_PRIORITY = ['bold', 'italic', 'h2', 'h3', 'bullet', 'link'];
const MOBILE_PRIORITY = ['mathInline', 'mathBlock', 'bold', 'h2', 'h3', 'italic'];
const moduleLog = createNamedLogger('MilkdownToolbar');

interface MilkdownToolbarProps {
	onInlineMath?(view: EditorView): void;
	restrictHeadings?: boolean;
	getCurrentFilePath: () => string;
	editor?: Editor;
	onDisplayMath?: () => void;
}

const MilkdownToolbar: React.FC<MilkdownToolbarProps> = ({
	getCurrentFilePath,
	onInlineMath,
	editor: hostEditor,
	restrictHeadings,
	onDisplayMath,
}) => {
	const [loading, getInstance] = useInstance();
	const appDocument = Boolean(onInlineMath);

	const entries = useMemo<ToolbarEntry[]>(
		() =>
			milkdownToolbarItems.filter(item => !isToolbarButton(item) ||
				(!(restrictHeadings && item.key === 'h1') && !(appDocument && item.key === 'fullscreen'))).map((item) =>
				isToolbarButton(item)
					? { key: item.key, label: t(item.title), icon: appDocument && item.key === 'mathInline' ? '𝑥²' : appDocument && item.key === 'mathBlock' ? '∑' : item.label }
					: { type: item.type },
			),
		[appDocument, restrictHeadings],
	);

	const run = (key: string) => {
		if (loading && !hostEditor) return;
		if (key === 'mathBlock' && onDisplayMath) { onDisplayMath(); return; }

		const item = milkdownToolbarItems.find(
			(entry) => isToolbarButton(entry) && entry.key === key,
		);
		const editor = hostEditor ?? getInstance();

		if (!item || !isToolbarButton(item) || !editor) return;

		try {
			editor.action((ctx) => {
				const view = ctx.get(editorViewCtx);
				if (onInlineMath && key === 'mathInline' && view.state.schema.nodes.math_inline) {
					if (!view.composing) onInlineMath(view);
					return;
				}
				const didRun = item.command(view, getCurrentFilePath);
				if (!didRun) {
					moduleLog.warn(`Milkdown toolbar command did not apply: ${key}`);
				}
			});
		} catch (error) {
			moduleLog.warn('Milkdown toolbar command failed:', error);
		}
	};

	return <PluginToolbar items={entries} priorityKeys={appDocument ? MOBILE_PRIORITY : VISUAL_PRIORITY}
		onRun={run} disabled={loading && !hostEditor} />;
};

export default MilkdownToolbar;
