// SPDX-License-Identifier: AGPL-3.0-or-later
import { EditorView } from '@codemirror/view';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon, FolderIcon, ListIcon, MoreHorizontalIcon } from '@/components/common/Icons';
import { linkNavigationService } from '@/services/LinkNavigationService';
import { useEditorTabs } from '@/hooks/useEditorTabs';
import type { EditorTab } from '@/types/editorTabs';
import { AppFormulaPreview } from '../../viewers/milkdown/toolbar/AppFormulaPreview';
import { appWriterMedia, rememberAppFile } from './RinspaceAppEntry';
import { t } from '@/i18n';
import './RinspaceWritingFocus.css';

const selector = '.milkdown-visual-pane .ProseMirror, .editor-wrapper .cm-content, .ui-viewer-content .cm-content';
const tools = ['\\', '$', '{', '}', '_', '^', '=', '+', '-', '/', '(', ')'];

// The keyboard can resize the visible viewport after the initial focus scroll.
// Reveal only the caret, without moving the selection or scrolling the WebView.
function revealCaret(editor: HTMLElement) {
  if (document.activeElement !== editor) return;
  const scroll = editor.closest<HTMLElement>('.milkdown-editor-host, .cm-scroller');
  const selection = window.getSelection();
  if (!scroll || !selection?.isCollapsed || !selection.rangeCount || !editor.contains(selection.anchorNode)) return;
  const caret = selection.getRangeAt(0).getBoundingClientRect();
  const anchor = selection.anchorNode;
  const line = caret.height ? caret : (anchor instanceof HTMLElement ? anchor : anchor?.parentElement)?.getBoundingClientRect();
  if (!line || !line.height || line.height >= scroll.clientHeight) return;
  const rect = scroll.getBoundingClientRect();
  const inset = Math.min(24, (scroll.clientHeight - line.height) / 2);
  if (line.bottom > rect.bottom - inset) scroll.scrollTop += line.bottom - rect.bottom + inset;
  else if (line.top < rect.top + inset) scroll.scrollTop += line.top - rect.top - inset;
}

type Group = 'files' | 'edit' | 'settings';
type Props = { projectId: string; markdown: boolean; book: boolean; title?: string };

export default function RinspaceWritingFocus({ projectId, ...documentProps }: Props) {
  const activeTab = useEditorTabs().getActiveTab();
  const activePath = activeTab?.filePath;
  useEffect(() => rememberAppFile(projectId, activePath), [activePath, projectId]);
  const { markdown } = documentProps;
  useLayoutEffect(() => {
    if (!markdown) return;
    const root = document.documentElement;
    root.dataset.rinMarkdown = 'true';
    // Output can be remembered from a LaTeX project. Markdown has no output pane.
    if (document.body.classList.contains('mobile-view-output')) {
      document.dispatchEvent(new CustomEvent('texlyre-mobile-view-request', { detail: { view: 'editor' } }));
    }
    return () => { delete root.dataset.rinMarkdown; };
  }, [markdown]);
  return <WritingControls key={activePath} activeTab={activeTab} {...documentProps} />;
}

function WritingControls({ activeTab, markdown, book, title }: Omit<Props, 'projectId'> & { activeTab: EditorTab | null }) {
  const path = activeTab?.filePath;
  const chapter = markdown && book && path?.endsWith('.md') && path !== '/main.md';
  const label = markdown && path === '/main.md' ? title || t('Files') : activeTab?.title;
  const [group, setGroup] = useState<Group>();
  const expanded = group !== undefined;
  const toggle = useRef<HTMLButtonElement>(null);

  // The controls live in three different parts of TeXlyre. Show one group
  // at a time, preserving the actual controls, shortcuts and disabled states.
  useLayoutEffect(() => {
    if (!group) return;
    const root = document.documentElement;
    root.dataset.rinTools = group;
    return () => { delete root.dataset.rinTools; };
  }, [group]);

  const openFiles = () => {
    setGroup(undefined);
    if (chapter) {
      void linkNavigationService.navigate({ type: 'file', value: '/main.md', from: 0, to: 0, fileType: 'markdown' });
    } else {
      document.dispatchEvent(new CustomEvent('texlyre-mobile-view-request', { detail: { view: 'explorer' } }));
    }
  };

  useEffect(() => {
    if (!expanded) return;
    const close = () => setGroup(undefined);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"], [role="menu"]')) return;
      close();
      toggle.current?.focus();
    };
    const changeView = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.mobile-bottom-nav, .editor-tab-action')) close();
    };
    document.addEventListener('click', changeView, true);
    document.addEventListener('keydown', escape);
    document.addEventListener('texlyre-mobile-view-request', close);
    return () => {
      document.removeEventListener('click', changeView, true);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('texlyre-mobile-view-request', close);
    };
  }, [expanded]);

  const [editor, setEditor] = useState<HTMLElement>();
  useEffect(() => {
    if (!window.matchMedia) return;
    const narrow = window.matchMedia(appWriterMedia);
    const select = () => {
      const active = document.activeElement;
      if (active?.closest('.rin-writing-tools, .rinspace-document-toolbar, .rin-latex-editor-submit')) return;
      const editing = narrow.matches && active instanceof HTMLElement && (
        active.matches('.rin-inline-form input') ||
        (active.isContentEditable && active.matches(selector) && !active.closest('[data-role="modal"], [data-role="chat"]'))
      );
      if (editing || !narrow.matches) setGroup(undefined);
      setEditor(editing ? active : undefined);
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

  const inlineFormula = editor instanceof HTMLInputElement;
  useEffect(() => {
    if (!editor) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let frame = 0;
    const position = () => {
      root.style.setProperty('--rin-writing-top', (viewport?.offsetTop ?? 0) + 'px');
    };
    const resize = () => {
      position();
      const height = viewport?.height ?? window.innerHeight;
      root.style.setProperty('--rin-writing-height', height + 'px');
      root.toggleAttribute('data-rin-short-viewport', height <= 250);
      if (inlineFormula) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => revealCaret(editor));
    };
    // The inline dialog follows the keyboard but has its own submit button.
    if (!inlineFormula) {
      root.dataset.rinWriting = 'true';
      editor.setAttribute('data-rin-input', 'true');
    }
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', position);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', position);
      window.removeEventListener('resize', resize);
      editor.removeAttribute('data-rin-input');
      delete root.dataset.rinWriting;
      root.removeAttribute('data-rin-short-viewport');
      root.style.removeProperty('--rin-writing-height');
      root.style.removeProperty('--rin-writing-top');
    };
  }, [editor, inlineFormula]);

  return <>
    <button type="button" className="rin-writer-file" onClick={openFiles}
      title={chapter ? t('Book chapters') : t('Explorer')}>
      {chapter ? <ListIcon /> : <FolderIcon />}
      <span>{chapter ? t('Book chapters') : label || t('Explorer')}</span>
      {activeTab?.isDirty && <span className="ui-status" data-tone="warning">•</span>}
    </button>
    <button type="button" ref={toggle} className="rin-writer-more"
      aria-expanded={expanded} aria-label={expanded ? t('Close') : t('More')}
      onClick={() => setGroup(expanded ? undefined : 'edit')}>
      {expanded ? <CloseIcon /> : <MoreHorizontalIcon />}
    </button>
    {expanded && <div className="rin-writer-options" role="group" aria-label={t('Tools')}>
      {(['files', 'edit', 'settings'] as const).map(item =>
        <button type="button" key={item} aria-pressed={group === item} onClick={() => setGroup(item)}>
          {item === 'files' ? t('Files') : item === 'edit' ? t('Edit') : t('Settings')}
        </button>)}
    </div>}
    {editor && !inlineFormula && <WritingTools editor={editor} done={() => { editor.blur(); setEditor(undefined); }} />}
  </>;
}

function WritingTools({ editor, done }: { editor: HTMLElement; done: () => void }) {
  const source = editor.classList.contains('cm-content');
  const formula = editor.closest<HTMLElement>('.rin-latex-editor-panel');
  const insert = (symbol: string) => {
    const view = EditorView.findFromDOM(editor);
    if (!view || view.state.readOnly || view.composing) return;
    view.focus();
    view.dispatch({ ...view.state.replaceSelection(symbol), userEvent: 'input.type', scrollIntoView: true });
  };
  return createPortal(<>
    {formula && <AppFormulaPreview editor={editor} />}
    <div className="rin-writing-tools" data-source={source} onMouseDown={event => event.preventDefault()}>
      <div>{source && tools.map(symbol => <button type="button" key={symbol} onClick={() => insert(symbol)}>{symbol}</button>)}</div>
      {!formula && <button type="button" onClick={done}>{t('Done')}</button>}
    </div>
  </>, formula ?? document.body);
}
