// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { t } from '@/i18n';
import { appWriterMedia } from '../../workspace/rinspace/RinspaceAppEntry';
import { useEditorTabs } from '@/hooks/useEditorTabs';
import Modal from '@/components/common/Modal';
import { PlusIcon, EditIcon, TrashIcon, ChevronUpIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from '@/components/common/Icons';
import { fileStorageEventEmitter } from '@/services/FileStoreService';
import { linkNavigationService } from '@/services/LinkNavigationService';
import { addMarkdownChapter, changeMarkdownBook, markdownChapterTitle, markdownFileText, readMarkdownBook, removeMarkdownChapter, renameMarkdownChapter, type MarkdownBookSnapshot } from './MarkdownBookFiles';
import { indentMarkdownChapter, moveMarkdownChapter } from './MarkdownBookCatalog';

const compact = () => document.documentElement.dataset.appWriter === 'true' &&
	Boolean(window.matchMedia?.(appWriterMedia).matches);

export default function MarkdownBookPanel({ projectId }: { projectId: string }) {
	const { tabs, closeTab } = useEditorTabs();
	const [snapshot, setSnapshot] = useState<MarkdownBookSnapshot>();
	const [epoch, setEpoch] = useState(0);
	const [error, setError] = useState('');
	const [expanded, setExpanded] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [edit, setEdit] = useState<{ oldPath?: string; path: string; title: string }>();
	const [deleting, setDeleting] = useState<string>();
	useEffect(() => fileStorageEventEmitter.onChange(() => setEpoch(value => value + 1)), []);
	useEffect(() => {
		let active = true;
		void readMarkdownBook().then(value => { if (active) setSnapshot(value); })
			.catch(cause => { if (active) setError(cause instanceof Error ? cause.message : t('Book catalog is unavailable')); });
		return () => { active = false; };
	}, [projectId, epoch]);
	const perform = async (action: () => Promise<void>) => {
		setBusy(true); setError('');
		try {
			await action();
			setExpanded(undefined); setEdit(undefined); setDeleting(undefined); setEpoch(value => value + 1);
			if (edit && !edit.oldPath && compact()) {
				void linkNavigationService.navigate({ type: 'file', value: '/' + edit.path, from: 0, to: 0, fileType: 'markdown' });
			}
		}
		catch (cause) { setError(cause instanceof Error ? cause.message : t('Book catalog is unavailable')); }
		finally { setBusy(false); }
	};
	const deleteChapter = async (path: string) => {
		const file = snapshot?.files.find(value => value.path === `/${path}`);
		await removeMarkdownChapter(projectId, path);
		for (const tab of tabs) if (tab.type === 'file' &&
			(tab.fileId === file?.id || tab.filePath === `/${path}`)) closeTab(tab.id);
	};
	const chapterTitle = (path: string) => {
		const file = snapshot?.files.find(value => value.path === `/${path}`);
		return file ? markdownChapterTitle(markdownFileText(file), path) : path;
	};
	const canIndent = (index: number, delta: -1 | 1) => {
		if (!snapshot) return false;
		try { return indentMarkdownChapter(snapshot.catalog, index, delta) !== snapshot.catalog; } catch { return false; }
	};
	return <section className='ui-stack rinspace-book-catalog' data-gap='md' aria-label={t('Book chapters')}>
		<div className='ui-toolbar' data-justify='between'>
			<h2>{snapshot?.displayTitle || t('Book chapters')}</h2>
			<button type='button' className='button secondary' disabled={busy || !snapshot} onClick={() => {
				let index = (snapshot?.catalog.chapters.length ?? 0) + 1;
				const paths = new Set(snapshot?.files.map(value => value.path));
				while (paths.has(`/chapters/chapter-${String(index).padStart(2, '0')}.md`)) index++;
				setEdit({ path: `chapters/chapter-${String(index).padStart(2, '0')}.md`, title: t('Chapter {{number}}', { number: index }) });
			}}><PlusIcon />{t('New chapter')}</button>
		</div>
		{error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
		<ol className='ui-list' data-gap='sm'>
			{snapshot?.catalog.chapters.map((chapter, index) => <li key={chapter.path} className='ui-list-item' data-justify='between' data-align='center' style={{ marginInlineStart: `${(chapter.level - 1) * 20}px` }}>
				<button type='button' className='button text rinspace-chapter-open' onClick={() => void linkNavigationService.navigate({ type: 'file', value: `/${chapter.path}`, from: 0, to: 0, fileType: 'markdown' })}>
					<strong>{chapterTitle(chapter.path)}</strong><span className='ui-meta'>{chapter.path}</span>
				</button>
				<button type='button' className='ui-icon-button rin-chapter-more' aria-label={t('More') + ' · ' + chapterTitle(chapter.path)}
					aria-expanded={expanded === chapter.path} onClick={() => setExpanded(expanded === chapter.path ? undefined : chapter.path)}>•••</button>
				<div className='ui-actions' data-expanded={expanded === chapter.path}>
					{([-1, 1] as const).map(direction => <button key={`move-${direction}`} type='button' className='ui-icon-button' disabled={busy || moveMarkdownChapter(snapshot.catalog, index, direction) === snapshot.catalog} title={direction < 0 ? t('Move up') : t('Move down')} onClick={() => void perform(() => changeMarkdownBook(projectId, value => moveMarkdownChapter(value, value.chapters.findIndex(item => item.path === chapter.path), direction)))}>{direction < 0 ? <ChevronUpIcon /> : <ChevronDownIcon />}</button>)}
					{([-1, 1] as const).map(delta => <button key={`indent-${delta}`} type='button' className='ui-icon-button' disabled={busy || !canIndent(index, delta)} title={delta < 0 ? t('Outdent chapter') : t('Indent chapter')} onClick={() => void perform(() => changeMarkdownBook(projectId, value => indentMarkdownChapter(value, value.chapters.findIndex(item => item.path === chapter.path), delta)))}>{delta < 0 ? <ChevronLeftIcon /> : <ChevronRightIcon />}</button>)}
					<button type='button' className='ui-icon-button' disabled={busy} title={t('Edit chapter')} onClick={() => setEdit({ oldPath: chapter.path, path: chapter.path, title: chapterTitle(chapter.path) })}><EditIcon /></button>
					<button type='button' className='ui-icon-button' disabled={busy || snapshot.catalog.chapters.length === 1} title={t('Delete chapter')} onClick={() => setDeleting(chapter.path)}><TrashIcon /></button>
				</div>
			</li>)}
		</ol>
		<Modal isOpen={Boolean(edit)} onClose={() => { if (!busy) setEdit(undefined); }} title={edit?.oldPath ? t('Edit chapter') : t('New chapter')} size='medium' closeOnClickOutside={false}>
			{edit && <form className='ui-stack' data-gap='md' onSubmit={event => {
				event.preventDefault();
				void perform(async () => {
					if (edit.oldPath) await renameMarkdownChapter(projectId, edit.oldPath, edit.path, edit.title);
					else await addMarkdownChapter(projectId, edit.path, edit.title);
				});
			}}>
				<label className='ui-field'><span className='ui-field-label'>{t('Chapter title')}</span><input className='ui-field-control' value={edit.title} onChange={event => setEdit({ ...edit, title: event.target.value })} required autoFocus /></label>
				<details className='rin-chapter-path' open={!compact()}>
					<summary>{t('Advanced')}</summary>
					<label className='ui-field'><span className='ui-field-label'>{t('File path')}</span><input className='ui-field-control' value={edit.path} onChange={event => setEdit({ ...edit, path: event.target.value })} required /></label>
				</details>
				{error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
				<div className='ui-actions' data-variant='modal'><button type='button' className='button secondary' disabled={busy} onClick={() => setEdit(undefined)}>{t('Cancel')}</button><button className='button primary' disabled={busy || !edit.title.trim()}>{t('Save')}</button></div>
			</form>}
		</Modal>
		<Modal isOpen={Boolean(deleting)} onClose={() => { if (!busy) setDeleting(undefined); }} title={t('Delete chapter')} size='small' closeOnClickOutside={false}>
			<p>{deleting && chapterTitle(deleting)}</p>
			{error && <p className='ui-message' data-tone='error' role='alert'>{error}</p>}
			<div className='ui-actions' data-variant='modal'><button type='button' className='button secondary' disabled={busy} onClick={() => setDeleting(undefined)}>{t('Cancel')}</button><button type='button' className='button danger' disabled={busy} onClick={() => deleting && void perform(() => deleteChapter(deleting))}>{t('Delete')}</button></div>
		</Modal>
	</section>;
}
