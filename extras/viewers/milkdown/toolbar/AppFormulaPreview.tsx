// SPDX-License-Identifier: AGPL-3.0-or-later
import { EditorView } from '@codemirror/view';
import katex from 'katex';
import { useEffect, useRef } from 'react';

type Props = { value: string; editor?: never } | { editor: HTMLElement; value?: never };

export function AppFormulaPreview({ value, editor }: Props) {
	const target = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const panel = target.current;
		if (!panel) return;
		let timer = 0;
		const draw = () => {
			const view = editor && EditorView.findFromDOM(editor);
			if (view?.composing) return;
			const doc = view?.state.doc;
			const text = doc && doc.length <= 4096 ? doc.toString() : value;
			panel.replaceChildren();
			if (!text?.trim() || text.length > 4096) return;
			try {
				katex.render(text, panel, {
					displayMode: Boolean(editor), strict: false, trust: false, maxExpand: 200, maxSize: 20,
				});
			} catch {
				// Incomplete TeX is normal while typing. Never change the draft.
				panel.replaceChildren();
			}
		};
		const schedule = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(draw, 100);
		};
		// The shared block editor owns its CodeMirror instance. Observe only
		// that instance while open, without changing its document or extensions.
		const observer = editor && new MutationObserver(schedule);
		if (editor) {
			observer?.observe(editor, { childList: true, subtree: true, characterData: true });
			editor.addEventListener('compositionend', schedule);
		}
		schedule();
		return () => {
			observer?.disconnect();
			editor?.removeEventListener('compositionend', schedule);
			window.clearTimeout(timer);
		};
	}, [editor, value]);
	return <div className="rin-math-preview" ref={target} aria-hidden="true" dir="ltr" />;
}
