// SPDX-License-Identifier: AGPL-3.0-or-later
import { $remark } from '@milkdown/kit/utils';

interface ImageTree {
	type: string;
	title?: unknown;
	children?: ImageTree[];
}

// Remark represents a missing title as null, while Milkdown's image schemas
// validate title/caption as strings. Preserve ordinary Markdown images in both
// inline and block form before the schema parser validates their attributes.
export function normalizeImageAttributes(node: ImageTree): void {
	if ((node.type === 'image' || node.type === 'image-block') && node.title == null)
		node.title = '';
	for (const child of node.children ?? []) normalizeImageAttributes(child);
}

export const projectImageAttributes = $remark(
	'rinspace-project-image-attributes',
	() => () => normalizeImageAttributes,
);
