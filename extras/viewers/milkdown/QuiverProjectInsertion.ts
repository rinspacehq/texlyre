// SPDX-License-Identifier: AGPL-3.0-or-later
import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state';

/** Insert a diagram after the current block without splitting an authored heading. */
export function quiverInsertionTransaction(state: EditorState, source: string): Transaction {
  const image = state.schema.nodes.image.createChecked({ src: source, alt: 'Quiver', title: '' });
  const paragraph = state.schema.nodes.paragraph.createChecked(null, image);
  const { $to } = state.selection;
  for (let depth = $to.depth; depth >= 0; depth--) {
    const position = depth ? $to.after(depth) : $to.pos;
    const target = state.doc.resolve(position);
    if (!target.parent.canReplaceWith(target.index(), target.index(), paragraph.type)) continue;
    const transaction = state.tr.insert(position, paragraph);
    return transaction.setSelection(TextSelection.near(transaction.doc.resolve(position + paragraph.nodeSize)));
  }
  throw new Error('The current selection cannot contain a diagram');
}
