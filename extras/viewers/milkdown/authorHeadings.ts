// SPDX-License-Identifier: AGPL-3.0-or-later
import type { MilkdownPlugin } from '@milkdown/kit/ctx';

// Run ahead of the default CommonMark shortcut. Loading or re-opening a
// source file must never rewrite historical headings or fenced code.
export const limitSectionDepth: MilkdownPlugin = (ctx) => async () => {
	const [{ SchemaReady, inputRulesCtx }, { InputRule }, { headingSchema }] = await Promise.all([
		import('@milkdown/kit/core'), import('@milkdown/kit/prose/inputrules'), import('@milkdown/kit/preset/commonmark'),
	]);
	await ctx.wait(SchemaReady);
	const rule = new InputRule(/^#{4,6}\s$/, (state, _match, start, end) => {
		const { $from, empty } = state.selection;
		if (!empty || $from.parent.type.name !== 'paragraph' || start !== $from.start()) return null;
		const tr = state.tr.delete(start, end);
		return tr.setBlockType(start, start, headingSchema.type(ctx), { level: 3 });
	});
	ctx.update(inputRulesCtx, rules => [rule, ...rules]);
	return () => { ctx.update(inputRulesCtx, rules => rules.filter(item => item !== rule)); };
};

// Shortcuts alone cannot cover Markdown and rich-text paste. Restrict only
// newly inserted or re-levelled headings, leaving hydrated content alone.
export const articleVisualHeadings: MilkdownPlugin = (ctx) => async () => {
	const [{ SchemaReady, prosePluginsCtx }, { Plugin }, { Mapping }] = await Promise.all([
		import('@milkdown/kit/core'), import('@milkdown/kit/prose/state'), import('@milkdown/kit/prose/transform'),
	]);
	await ctx.wait(SchemaReady);
	const plugin = new Plugin({
		appendTransaction(transactions, before, after) {
			if (!transactions.some(tr => tr.docChanged && tr.getMeta('addToHistory') !== false)) return null;
			const start = before.doc.content.findDiffStart(after.doc.content);
			const end = before.doc.content.findDiffEnd(after.doc.content);
			if (start === null || !end) return null;
			const mapping = new Mapping();
			for (const tr of transactions) mapping.appendMapping(tr.mapping);
			const back = mapping.invert();
			const result = after.tr;
			after.doc.nodesBetween(start, Math.max(start, end.b), (node, pos) => {
				if (node.type.name !== 'heading') return;
				const level = node.attrs.level;
				if (level === 2 || level === 3) return;
				const old = back.mapResult(pos);
				const original = !old.deleted && before.doc.nodeAt(old.pos);
				if (original && original.type === node.type && original.attrs.level === level) return;
				result.setNodeMarkup(pos, undefined, { ...node.attrs, level: level === 1 ? 2 : 3 });
			});
			return result.docChanged ? result : null;
		},
	});
	ctx.update(prosePluginsCtx, plugins => [...plugins, plugin]);
	return () => { ctx.update(prosePluginsCtx, plugins => plugins.filter(item => item !== plugin)); };
};
