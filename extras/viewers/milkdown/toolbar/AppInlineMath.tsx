// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import type { EditorView } from '@milkdown/kit/prose/view';
import { t } from '@/i18n';
import Modal from '@/components/common/Modal';
import { AppFormulaPreview } from './AppFormulaPreview';
import { TextSelection } from '@milkdown/kit/prose/state';

export type InlineTarget = { view: EditorView; at?: number };

// Wait for confirmation before changing the document. An empty inline atom
// has no touch target, and cancelling must leave the original selection intact.
export function AppInlineMath({ view, at, onClose }: InlineTarget & { onClose(): void }) {
	const [start] = useState(view.state);
	const { from, to } = start.selection;
	const [value, setValue] = useState<string>(() => at === undefined ? start.doc.textBetween(from, to, ' ') : start.doc.nodeAt(at)?.attrs.value ?? '');
	const [changed, setChanged] = useState(false);

	const close = () => {
		onClose();
		if (!view.isDestroyed) view.focus();
	};
	return <Modal isOpen title={t('Edit formula')} size="small" onClose={close}>
		<form className="rin-inline-form" onSubmit={event => {
			event.preventDefault();
			if (!value.trim()) return;
			if (view.isDestroyed || !view.editable || !view.state.doc.eq(start.doc) || (at === undefined && !view.state.selection.eq(start.selection))) {
				setChanged(true);
				return;
			}
			const node = start.schema.nodes.math_inline.create({ value: value.trim() });
			const tr = view.state.tr;
			if (at === undefined) tr.replaceSelectionWith(node, false);
			else tr.replaceWith(at, at + node.nodeSize, node);
			const after = at === undefined ? tr.selection.to : at + node.nodeSize;
			view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(after), 1)).scrollIntoView());
			close();
		}}>
			<input autoFocus className="ui-field-control" aria-label={t('Edit formula')}
				autoComplete="off" autoCapitalize="off" spellCheck={false} dir="ltr"
				value={value} onChange={event => setValue(event.target.value)} />
			<button className="button primary" type="submit" disabled={!value.trim() || changed}>{t('Done')}</button>
			<AppFormulaPreview value={value} />
			{changed && <p className="ui-message" role="alert">{t('The file changed outside this editor. Your unsaved draft has been retained.')}</p>}
		</form>
	</Modal>;
}
