// SPDX-License-Identifier: AGPL-3.0-or-later
import type { EditorView } from '@milkdown/kit/prose/view';

// Keep numeric positions only. Do not focus the field or open the soft keyboard
// on navigation, and never replace a tap that arrived while loading.
export function trackWritingPosition(view: EditorView, project: string, file: string) {
  const key = 'rinspace:app:cursor:' + project + ':' + file;
  let stopped = false;
  let interacted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    if (!interacted || stopped || view.isDestroyed || view.composing) return;
    const { doc, selection } = view.state;
    try { localStorage.setItem(key, JSON.stringify({ size: doc.content.size, head: selection.head })); } catch { /* Optional. */ }
  };
  const schedule = () => {
    if (!view.hasFocus()) return;
    interacted = true;
    clearTimeout(timer);
    timer = setTimeout(save, 300);
  };
  const restore = async () => {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (!saved || !Number.isSafeInteger(saved.head) || saved.head < 0 || saved.head > saved.size) return;
    const { TextSelection } = await import('@milkdown/kit/prose/state');
    if (stopped || interacted || view.isDestroyed || view.hasFocus() || view.composing ||
      saved.size !== view.state.doc.content.size) return;
    const { doc, tr } = view.state;
    view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(saved.head))).setMeta('addToHistory', false).scrollIntoView());
  };
  void restore().catch(() => { /* Missing or expired position. */ });
  document.addEventListener('selectionchange', schedule);
  view.dom.addEventListener('input', schedule);
  view.dom.addEventListener('blur', save);
  document.addEventListener('visibilitychange', save);
  return () => {
    clearTimeout(timer);
    save();
    stopped = true;
    document.removeEventListener('selectionchange', schedule);
    view.dom.removeEventListener('input', schedule);
    view.dom.removeEventListener('blur', save);
    document.removeEventListener('visibilitychange', save);
  };
}
