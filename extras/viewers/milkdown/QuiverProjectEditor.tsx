// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editorViewCtx, type Editor } from '@milkdown/kit/core';
import type { SelectionBookmark } from '@milkdown/kit/prose/state';
import { insert } from '@milkdown/kit/utils';
import { t } from '@/i18n';
import Modal from '@/components/common/Modal';
import { fileStoreService } from '@/services/FileStoreService';
import { pluginRegistry } from '@/plugins/PluginRegistry';
import { createQuiverProjectAssets, quiverRelativePath } from './QuiverProjectAssets';

/** Reuse the existing same-origin Quiver application, with real project assets. */
export default function QuiverProjectEditor({ editor, getCurrentFilePath }: { editor?: Editor; getCurrentFilePath(): string }) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pathReader = useRef(getCurrentFilePath);
  useLayoutEffect(() => { pathReader.current = getCurrentFilePath; }, [getCurrentFilePath]);
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const selection = useRef<SelectionBookmark | undefined>(undefined);
  const target = useRef<{ projectId: string; path: string; document: unknown } | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController(); controller.current = abort;
    const message = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow ||
        event.data?.scope !== 'rin-quiver' || event.data?.type !== 'export-tikzcd-result' ||
        !pending.current || event.data.requestId !== pending.current.id) return;
      clearTimeout(pending.current.timer); pending.current = undefined;
      void (async () => {
        try {
          if (event.data.ok !== true || typeof event.data.payload?.data !== 'string') throw new Error(t('Unable to export the Quiver diagram'));
          const context = target.current;
          if (!editor || !context || fileStoreService.getCurrentProjectId() !== context.projectId) throw new Error(t('Workspace changed'));
          const assets = await createQuiverProjectAssets(context.projectId, event.data.payload.data, abort.signal);
          if (abort.signal.aborted || pathReader.current() !== context.path || fileStoreService.getCurrentProjectId() !== context.projectId)
            throw new Error(t('Workspace changed'));
          editor.action(ctx => {
            const view = ctx.get(editorViewCtx);
            if (view.state.doc !== context.document) throw new Error(t('The manuscript changed. Review the draft again.'));
            if (view.composing) throw new Error(t('Finish text composition before saving or applying external edits.'));
            if (selection.current) view.dispatch(view.state.tr.setSelection(selection.current.resolve(view.state.doc)));
            const before = view.state.doc;
            insert(`\n\n![Quiver](${quiverRelativePath(context.path, assets.svgPath)})\n\n`)(ctx);
            if (view.state.doc.eq(before)) throw new Error(t('Unable to render the Quiver diagram'));
            view.focus();
          });
          setOpen(false);
        } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : t('Unable to render the Quiver diagram')); }
        finally { if (!abort.signal.aborted) setBusy(false); }
      })();
    };
    window.addEventListener('message', message);
    return () => { abort.abort(); if (pending.current) clearTimeout(pending.current.timer); pending.current = undefined; window.removeEventListener('message', message); };
  }, [open, editor]);
  // The iframe and rendering API are part of the first-party host. Local-only
  // installations retain all existing file/image controls without a dead entry.
  const host = pluginRegistry.getWorkspaceExtensions().host?.getCurrentContext?.();
  if (location.hostname !== 'rinspace.com' || host?.mode !== 'managed' ||
    !host.capabilities.includes('write-source')) return null;
  return <>
    <button type='button' className='ui-icon-button' title={t('Quiver diagram')} aria-label={t('Quiver diagram')} disabled={!editor} onClick={() => {
      if (!editor) return;
      editor.action(ctx => {
        const view = ctx.get(editorViewCtx);
        selection.current = view.state.selection.getBookmark();
        target.current = { projectId: fileStoreService.getCurrentProjectId(), path: getCurrentFilePath(), document: view.state.doc };
      });
      setError(''); setReady(false); setBusy(false); setOpen(true);
    }}>⇄</button>
    <Modal isOpen={open} onClose={() => { if (!busy) setOpen(false); }} title={t('Quiver diagram')} size='large' closeOnClickOutside={false}>
      {open && <iframe ref={frame} src='/quiver/?rinWriter=1' title={t('Quiver diagram')} className='rinspace-quiver-frame' onLoad={() => setReady(true)} />}
      {error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
      <div className='ui-actions' data-variant='modal'>
        <button type='button' className='button secondary' disabled={busy} onClick={() => setOpen(false)}>{t('Cancel')}</button>
        <button type='button' className='button primary' disabled={busy || !ready} onClick={() => {
          const id = crypto.randomUUID(); setBusy(true); setError('');
          pending.current = { id, timer: setTimeout(() => { pending.current = undefined; setBusy(false); setError(t('Unable to export the Quiver diagram')); }, 10000) };
          frame.current?.contentWindow?.postMessage({ scope: 'rin-quiver', type: 'export-tikzcd', requestId: id }, location.origin);
        }}>{busy ? t('Saving...') : t('Insert')}</button>
      </div>
    </Modal>
  </>;
}
