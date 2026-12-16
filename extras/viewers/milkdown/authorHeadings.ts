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
