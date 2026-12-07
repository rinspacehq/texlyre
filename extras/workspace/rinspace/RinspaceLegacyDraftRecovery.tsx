// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { t } from '@/i18n';
import Modal from '@/components/common/Modal';
import { FileTextIcon } from '@/components/common/Icons';
import { linkNavigationService } from '@/services/LinkNavigationService';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import { legacyDraftTarget, loadLegacyMarkdownDrafts, type LegacyMarkdownDraft } from './RinspaceLegacyMarkdownDraft';
import { restoreLegacyMarkdownDraft } from './RinspaceLegacyMarkdownRestore';

export default function RinspaceLegacyDraftRecovery({ actorId, projectId, project }: {
	actorId: string; projectId: string; project: WorkspaceCatalogProject;
}) {
	const [drafts, setDrafts] = useState<LegacyMarkdownDraft[]>([]);
	const [selected, setSelected] = useState<LegacyMarkdownDraft>();
	const [baseline, setBaseline] = useState<string>();
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	useEffect(() => {
		if (project.management?.sourceFormat !== 'markdown') return;
		const controller = new AbortController();
		void loadLegacyMarkdownDrafts(actorId, project, controller.signal).then(async values => {
			const remaining: LegacyMarkdownDraft[] = [];
			for (const draft of values) {
				if (sessionStorage.getItem(`rinspace:legacy-restored:${draft.key}`) === String(draft.savedAt)) continue;
				try { if ((await legacyDraftTarget(projectId, project, draft)).content === draft.markdown) continue; } catch { /* Keep unmatched recovery entries visible. */ }
				remaining.push(draft);
			}
			if (!controller.signal.aborted) { setDrafts(remaining); setSelected(remaining[0]); }
		}).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t('Draft recovery is unavailable')); });
		return () => controller.abort();
	}, [actorId, projectId, project]);
	useEffect(() => {
		let active = true;
		if (open && selected) void legacyDraftTarget(projectId, project, selected, true)
			.then(value => { if (active) setBaseline(value.content); })
			.catch(cause => { if (active) setError(cause instanceof Error ? cause.message : t('Draft recovery is unavailable')); });
		return () => { active = false; };
	}, [open, selected, projectId, project]);
	const restore = async () => {
		if (!selected || baseline === undefined) return;
		setBusy(true); setError('');
		try {
			const path = await restoreLegacyMarkdownDraft(actorId, projectId, project, selected, baseline);
			sessionStorage.setItem(`rinspace:legacy-restored:${selected.key}`, String(selected.savedAt));
			setDrafts(values => values.filter(value => value.key !== selected.key));
			setOpen(false);
			linkNavigationService.navigateToFileAndLine(path, 1);
		} catch (cause) { setError(cause instanceof Error ? cause.message : t('Draft recovery is unavailable')); }
		finally { setBusy(false); }
	};
	if (!drafts.length) return null;
	return <>
		<button type='button' className='ui-icon-button' data-size='sm' title={t('Recover previous Markdown draft')} aria-label={t('Recover previous Markdown draft')} onClick={() => { setBaseline(undefined); setOpen(true); }}><FileTextIcon /></button>
		<Modal isOpen={open} onClose={() => { if (!busy) setOpen(false); }} title={t('Recover previous Markdown draft')} size='large' closeOnClickOutside={false}>
			<div className='ui-stack' data-gap='md'>
				<select aria-label={t('Draft')} value={selected?.key} onChange={event => { setBaseline(undefined); setError(''); setSelected(drafts.find(value => value.key === event.target.value)); }}>
					{drafts.map(value => <option key={value.key} value={value.key}>{value.title || value.sectionId || t('Untitled')} · {new Date(value.savedAt).toLocaleString()}</option>)}
				</select>
				{error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
				<div className='rinspace-draft-comparison'>
					<div><strong>{t('Current manuscript')}</strong><pre>{baseline}</pre></div>
					<div><strong>{t('Previous draft')}</strong><pre>{selected?.markdown}</pre></div>
				</div>
				<p className='ui-meta'>{t('The original draft is retained. Restoring does not publish your work.')}</p>
				<div className='ui-actions' data-variant='modal'><button type='button' className='button secondary' disabled={busy} onClick={() => setOpen(false)}>{t('Cancel')}</button><button type='button' className='button primary' disabled={busy || baseline === undefined} onClick={() => void restore()}>{t('Restore into editor')}</button></div>
			</div>
		</Modal>
	</>;
}
