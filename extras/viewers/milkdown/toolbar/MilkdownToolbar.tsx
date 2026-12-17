// extras/viewers/milkdown/toolbar/MilkdownToolbar.tsx
import type React from 'react';
import { useMemo } from 'react';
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
const moduleLog = createNamedLogger('MilkdownToolbar');

interface MilkdownToolbarProps {
	restrictHeadings?: boolean;
	getCurrentFilePath: () => string;
	editor?: Editor;
	onDisplayMath?: () => void;
}

const MilkdownToolbar: React.FC<MilkdownToolbarProps> = ({
	getCurrentFilePath,
	editor: hostEditor,
	restrictHeadings,
	onDisplayMath,
}) => {
	const [loading, getInstance] = useInstance();

	const entries = useMemo<ToolbarEntry[]>(
		() =>
			milkdownToolbarItems.filter(item => !restrictHeadings || !isToolbarButton(item) || item.key !== 'h1').map((item) =>
				isToolbarButton(item)
					? { key: item.key, label: t(item.title), icon: item.label }
					: { type: item.type },
			),
		[restrictHeadings],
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
				const didRun = item.command(view, getCurrentFilePath);
				if (!didRun) {
					moduleLog.warn(`Milkdown toolbar command did not apply: ${key}`);
				}
			});
		} catch (error) {
			moduleLog.warn('Milkdown toolbar command failed:', error);
		}
	};

	return <PluginToolbar items={entries} priorityKeys={VISUAL_PRIORITY} onRun={run} disabled={loading && !hostEditor} />;
};

export default MilkdownToolbar;
