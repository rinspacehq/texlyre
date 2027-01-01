// SPDX-License-Identifier: AGPL-3.0-or-later
import { EditorView } from '@codemirror/view';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEditorTabs } from '@/hooks/useEditorTabs';
import { rememberAppFile } from './RinspaceAppEntry';
import { t } from '@/i18n';
import './RinspaceWritingFocus.css';

const selector = '.milkdown-visual-pane .ProseMirror, .editor-wrapper .cm-content, .ui-viewer-content .cm-content';
const tools = ['\\', '$', '{', '}', '_', '^', '=', '+', '-', '/', '(', ')'];

export default function RinspaceWritingFocus({ projectId }: { projectId: string }) {
  const activePath = useEditorTabs().getActiveTab()?.filePath;
  useEffect(() => { rememberAppFile(projectId, activePath); }, [activePath, projectId]);
  const [editor, setEditor] = useState<HTMLElement>();
  useEffect(() => {
    if (!window.matchMedia) return;
    const narrow = window.matchMedia('(max-width: 759px)');
    const select = () => {
      const active = document.activeElement;
      if (active?.closest('.rin-writing-tools, .rinspace-document-toolbar')) return;
      setEditor(narrow.matches && active instanceof HTMLElement && active.isContentEditable &&
        active.matches(selector) && !active.closest('[data-role="modal"], [data-role="chat"]') ? active : undefined);
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(select);
    };
    select();
    narrow.addEventListener('change', select);
    document.addEventListener('focusin', select);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      narrow.removeEventListener('change', select);
      document.removeEventListener('focusin', select);
      document.removeEventListener('focusout', schedule);
    };
  }, []);

  useEffect(() => {
    if (!editor) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const resize = () => {
      root.style.setProperty('--rin-writing-height', (viewport?.height ?? window.innerHeight) + 'px');
      root.style.setProperty('--rin-writing-top', (viewport?.offsetTop ?? 0) + 'px');
    };
    root.dataset.rinWriting = 'true';
    editor.setAttribute('data-rin-input', 'true');
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
      editor.removeAttribute('data-rin-input');
      delete root.dataset.rinWriting;
      root.style.removeProperty('--rin-writing-height');
      root.style.removeProperty('--rin-writing-top');
    };
  }, [editor]);

  if (!editor) return null;
  const source = editor.classList.contains('cm-content');
  const insert = (symbol: string) => {
    const view = EditorView.findFromDOM(editor);
    if (!view || view.state.readOnly || view.composing) return;
    view.focus();
    view.dispatch({ ...view.state.replaceSelection(symbol), userEvent: 'input.type', scrollIntoView: true });
  };
  return createPortal(<div className="rin-writing-tools" data-source={source} onMouseDown={event => event.preventDefault()}>
    <div>{source && tools.map(symbol => <button type="button" key={symbol} onClick={() => insert(symbol)}>{symbol}</button>)}</div>
    <button type="button" onClick={() => { editor.blur(); setEditor(undefined); }}>{t('Done')}</button>
  </div>, document.body);
}
