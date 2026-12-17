// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ToolbarButton, ToolbarEntry } from './PluginToolbar';

interface ToolbarMetrics {
	available: number;
	button: number;
	separator: number;
	gap: number;
}

// Plugin actions share one theme-defined icon button size. The spacer in
// the tail consumes a flex gap on each side but has no intrinsic width.
export function hiddenToolbarItems(
	groups: ToolbarButton[][],
	tail: ToolbarEntry[],
	metrics: ToolbarMetrics,
	priority: readonly string[] = [],
	protectedTailGroups = 0,
): Set<string> {
	const { available, button, separator, gap } = metrics;
	const buttons = groups.flat();
	const tailSize = tail.reduce((size, entry) => {
		if (!('type' in entry)) return size + button;
		return size + (entry.type === 'split' ? separator : 0);
	}, 0);
	function width(count: number, sections: number, more: boolean) {
		const splits = Math.max(0, sections + Number(more) - 1);
		const controls = count + Number(more);
		const gaps = Math.max(0, controls + splits + tail.length - 1);
		return controls * button + splits * separator + gaps * gap + tailSize;
	}

	// An overflow trigger only takes up space when something is hidden.
	if (width(buttons.length, groups.length, false) <= available) return new Set();

	const hidden = new Set(buttons.map(item => item.key));
	const visibleGroups = new Set<number>();
	function include(group: number, items: ToolbarButton[]) {
		const extra = items.filter(item => hidden.has(item.key));
		if (!extra.length) return;
		const count = buttons.length - hidden.size + extra.length;
		const sections = visibleGroups.size + Number(!visibleGroups.has(group));
		if (width(count, sections, true) > available) return;
		visibleGroups.add(group);
		for (const item of extra) hidden.delete(item.key);
	}

	// Keep contextual table/color controls together in scoped editors.
	const boundary = Math.max(0, groups.length - protectedTailGroups);
	for (let i = boundary; i < groups.length; i++) include(i, groups[i]);
	for (const key of priority) {
		const index = groups.findIndex(group => group.some(item => item.key === key));
		if (index >= 0) include(index, groups[index].filter(item => item.key === key));
	}
	for (let i = 0; i < boundary; i++) {
		if (priority.length) {
			for (const item of groups[i]) include(i, [item]);
		} else {
			include(i, groups[i]);
		}
	}
	return hidden;
}
