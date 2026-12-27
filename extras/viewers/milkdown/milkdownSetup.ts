// extras/viewers/milkdown/milkdownSetup.ts
import { t } from '@/i18n';
import {
	Editor,
	rootCtx,
	defaultValueCtx,
	editorViewCtx,
	editorViewOptionsCtx,
	serializerCtx,
	parserCtx,
	remarkStringifyOptionsCtx,
} from '@milkdown/kit/core';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import { history } from '@milkdown/kit/plugin/history';
import { closeHistory } from '@milkdown/kit/prose/history';
import { listener } from '@milkdown/kit/plugin/listener';
import { tableBlock } from '@milkdown/kit/component/table-block';
import { listItemBlockComponent } from '@milkdown/kit/component/list-item-block';
import {
	linkTooltipPlugin,
	configureLinkTooltip,
} from '@milkdown/kit/component/link-tooltip';
import { Slice } from '@milkdown/kit/prose/model';
import { Plugin, TextSelection } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import type { Ctx } from '@milkdown/kit/ctx';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { Paragraph } from 'mdast';
import {
	codeBlockComponent,
	codeBlockConfig,
} from '@milkdown/kit/component/code-block';
import {
	LanguageDescription,
	defaultHighlightStyle,
	syntaxHighlighting,
} from '@codemirror/language';
import { languages as allLanguages } from '@codemirror/language-data';
import { latex } from 'codemirror-lang-latex';
import { bibtex } from 'codemirror-lang-bib';

import { safeTypst as typst } from '@/extensions/codemirror/languages/safeTypstPatch';
import { resolveHighlightTheme } from '@/extensions/codemirror/HighlightThemeExtension';
import type { HighlightTheme } from '@/types/editor';
import {
	applyDocumentTextEdits,
	type DocumentTextEdit,
	type HostDocumentEditOrigin,
} from '@/services/DocumentTextEdits';
import { createLinkClickHandler } from './linkClick';
import {
	mathBlockInputRule,
	mathBlockSchema,
	mathBlockView,
	mathInlineInputRule,
	mathInlineSchema,
	mathInlineView,
	remarkMathPlugin,
} from './plugins/math';
import {
	frontmatterSchema,
	remarkFrontmatterPlugin,
} from './plugins/frontmatter';

export const MILKDOWN_THEME_CLASS = 'texlyre-milkdown';

interface MilkdownConfigOptions {
	root: HTMLElement;
	defaultValue: string;
	editable: () => boolean;
	onMarkdownUpdated: (markdown: string) => void;
	plugins?: MilkdownPlugin[];
	getCurrentFilePath: () => string;
	enabledPlugins?: Set<string>;
	highlightTheme?: HighlightTheme;
}

const codeBlockLanguages: LanguageDescription[] = [
	...allLanguages,

	LanguageDescription.of({
		name: 'LaTeX',
		alias: ['latex', 'tex'],
		extensions: ['latex', 'ltx', 'tex', 'sty', 'cls'],
		support: latex(),
	}),

	LanguageDescription.of({
		name: 'Typst',
		alias: ['typst', 'typ'],
		extensions: ['typst', 'typ'],
		support: typst(),
	}),

	LanguageDescription.of({
		name: 'BibTeX',
		alias: ['bibtex', 'bib', 'biblatex'],
		extensions: ['bibtex', 'biblatex', 'bib'],
		support: bibtex(),
	}),
];

export function configureMilkdownEditor(
	options: MilkdownConfigOptions,
): Editor {
	const {
		root,
		defaultValue,
		editable,
		onMarkdownUpdated,
		plugins,
		getCurrentFilePath,
		enabledPlugins,
	} = options;

	const isEnabled = (id: string) => enabledPlugins?.has(id) ?? true;

	const editor = Editor.make()
		.config((ctx) => {
			ctx.set(rootCtx, root);
			ctx.set(defaultValueCtx, defaultValue);

			ctx.set(remarkStringifyOptionsCtx, {
				bullet: '-',
				rule: '-',
				ruleRepetition: 3,
				ruleSpaces: false,
				setext: false,
				listItemIndent: 'one',
				tightDefinitions: true,
				handlers: {
					paragraph: (node, _parent, state, info) => {
						const lastIndex = node.children.length - 1;
						const children = node.children.map(
							(child: Paragraph['children'][number], index: number) => {
								if (child.type !== 'text') return child;

								let value = child.value;
								if (index === 0) value = value.replace(/^ +/, '');
								if (index === lastIndex) value = value.replace(/ +$/, '');

								return value === child.value ? child : { ...child, value };
							},
						);

						return state.containerPhrasing({ ...node, children }, info);
					},
				},
			});

			ctx.update(editorViewOptionsCtx, (prev) => ({
				...prev,
				attributes: {
					class: MILKDOWN_THEME_CLASS,
					spellcheck: 'true',
				},
				editable,
				handleClick: createLinkClickHandler(getCurrentFilePath),
			}));

			if (isEnabled('link-tooltip')) {
				configureLinkTooltip(ctx);
			}

			if (isEnabled('code-block')) {
				ctx.update(codeBlockConfig.key, (defaultConfig) => ({
					...defaultConfig,
					languages: codeBlockLanguages,

					extensions: [
						...(defaultConfig.extensions ?? []),
						options.highlightTheme
							? resolveHighlightTheme(options.highlightTheme)
							: syntaxHighlighting(defaultHighlightStyle),
					],
				}));
			}

		})
		.use(commonmark)
		.use(remarkFrontmatterPlugin)
		.use(frontmatterSchema)
		.use(history)
		.use(listener)
		// The listener plugin debounces Markdown events. Capture each transaction
		// synchronously so immediately switching files cannot discard the last input.
		.use($prose(ctx => new Plugin({
			view: () => ({
				update: (view, previous) => {
					if (!view.state.doc.eq(previous.doc))
						onMarkdownUpdated(ctx.get(serializerCtx)(view.state.doc));
				},
			}),
		})))
		.use(listItemBlockComponent);

	if (isEnabled('code-block')) {
		editor.use(codeBlockComponent);
	}

	if (isEnabled('math-inline')) {
		editor
			.use(remarkMathPlugin)
			.use(mathInlineSchema)
			.use(mathInlineView)
			.use(mathInlineInputRule)
			.use(mathBlockSchema)
			.use(mathBlockView)
			.use(mathBlockInputRule);
	}

	if (isEnabled('gfm')) {
		editor.use(gfm);
	}

	if (isEnabled('table-block')) {
		editor.use(tableBlock);
	}

	if (isEnabled('link-tooltip')) {
		editor.use(linkTooltipPlugin);
	}

	if (plugins) {
		for (const plugin of plugins) {
			editor.use(plugin);
		}
	}

	return editor;
}

export function readMarkdown(ctx: Ctx): string {
	const view = ctx.get(editorViewCtx);
	const serializer = ctx.get(serializerCtx);

	return serializer(view.state.doc);
}

export function applyMarkdownHostEdits(
	ctx: Ctx,
	edits: readonly DocumentTextEdit[],
	origin: HostDocumentEditOrigin,
): string {
	const view: EditorView = ctx.get(editorViewCtx);
	if (view.composing) throw new Error(t('Finish text composition before saving or applying external edits.'));
	const parser = ctx.get(parserCtx);
	const current = readMarkdown(ctx);
	const markdown = applyDocumentTextEdits(current, edits);
	const doc = parser(markdown);

	if (!doc) throw new Error('Milkdown could not parse the host edit');
	// The adapter may have changed since preview. Reject a lossy round trip
	// before dispatch, while the user's document and undo history are intact.
	if (ctx.get(serializerCtx)(doc) !== markdown) {
		throw new Error('Milkdown cannot preserve this edit exactly');
	}

	const state = view.state;
	const tr = closeHistory(state.tr);
	tr.replace(0, state.doc.content.size, new Slice(doc.content, 0, 0));
	tr.setSelection(
		TextSelection.create(tr.doc, Math.min(state.selection.anchor, tr.doc.content.size)),
	);
	tr.setMeta('rinspace-host-file-edit-origin', origin);
	view.dispatch(tr);

	// The first boundary keeps the Agent edit separate from earlier input. The
	// second keeps a following IME composition from joining the Agent event.
	view.dispatch(closeHistory(view.state.tr).setMeta('addToHistory', false));

	return readMarkdown(ctx);
}

export function replaceMarkdown(ctx: Ctx, markdown: string): void {
	const view: EditorView = ctx.get(editorViewCtx);
	const parser = ctx.get(parserCtx);
	const doc = parser(markdown);

	if (!doc) return;

	const state = view.state;
	const tr = state.tr;

	tr.replace(0, state.doc.content.size, new Slice(doc.content, 0, 0));

	const anchor = Math.min(state.selection.anchor, tr.doc.content.size);

	tr.setSelection(TextSelection.create(tr.doc, anchor));
	view.dispatch(tr.setMeta('addToHistory', false));
}
