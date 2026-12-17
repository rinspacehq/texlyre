// SPDX-License-Identifier: AGPL-3.0-or-later
import type React from 'react';
import { useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import RinspaceTagPicker from './RinspaceTagPicker';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';

import RinspaceCoverField from './RinspaceCoverField';
import { loadRinspaceSession } from './RinspaceSession';
import {
	updateProject,
	type BindableTag,
	type ProjectKind,
	type ProjectManagementIntent,
	type ProjectManagementResult,
} from './RinspaceProjectCreation';

interface Props {
	project: WorkspaceCatalogProject;
	onClose(): void;
	onSaved(result: ProjectManagementResult, acceptedProject?: WorkspaceCatalogProject): void | Promise<void>;
	beforeSave?(input: ProjectManagementIntent, signal: AbortSignal): Promise<Partial<ProjectManagementIntent>>;
	publishSource?: boolean;
	onBusyChange?(busy: boolean): void;
	busyLabel?: string;
	disabled?: boolean;
	saveProject?(input: ProjectManagementIntent, signal: AbortSignal): Promise<ProjectManagementResult>;
}

const RinspaceProjectEdit: React.FC<Props> = ({
	project,
	onClose,
	onSaved,
	beforeSave,
	publishSource,
	onBusyChange,
	busyLabel,
	disabled = false,
	saveProject,
}) => {
	const management = project.management;
	const [actorId, setActorId] = useState('');
	const [title, setTitle] = useState(management?.untitled ? '' : project.name);
	const [excerpt, setExcerpt] = useState(
		management?.excerpt ?? project.description,
	);
	const [coverRef, setCoverRef] = useState(management?.coverUrl || '');
	const [visibility, setVisibility] = useState<'private' | 'open'>(
		management?.sourceVisibility || (project.private ? 'private' : 'open'),
	);
	const [publicationStatus, setPublicationStatus] = useState<
		'draft' | 'published'
	>(management?.publicationStatus || 'draft');
	const [selectedTags, setSelectedTags] = useState<BindableTag[]>(
		() =>
			management?.tags.map((tag) => ({
				...tag,
				usageScope: '',
				parentTagIds: [],
			})) || [],
	);
	const [busy, setBusy] = useState(false);
	const saving = useRef(false);
	const blocked = busy || disabled;
	useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
	const [error, setError] = useState('');
	const kind = (
		project.contentType === 'book' ? 'book' : 'article'
	) satisfies ProjectKind;

	useEffect(() => {
		const controller = new AbortController();
		void loadRinspaceSession(globalThis.fetch, controller.signal)
			.then((session) => setActorId(session.user.id))
			.catch((cause: unknown) => {
				if (!controller.signal.aborted)
					setError(
						cause instanceof Error
							? cause.message
							: t('Rinspace is unavailable'),
					);
			});
		return () => controller.abort();
	}, []);
	if (!management)
		return (
			<p className='ui-message' data-tone='error'>
				{t('This project cannot be managed from the project home.')}
			</p>
		);

	const save = async () => {
		if ((!title.trim() && publicationStatus === 'published') || !actorId || blocked || saving.current) return;
		saving.current = true;
		setBusy(true);
		setError('');
		const controller = new AbortController();
		try {
			const input: ProjectManagementIntent = {
					title: title.trim(),
					excerpt: excerpt.trim(),
					coverRef,
					sourceVisibility: visibility,
					publicationStatus,
					tagIds: selectedTags.map((tag) => tag.id),
			};
			const source = await beforeSave?.(input, controller.signal);
			const prepared = { ...input, ...source };
			const result = saveProject ? await saveProject(prepared, controller.signal) : await updateProject(
				project.id,
				prepared,
				controller.signal,
				actorId,
			);
			await onSaved(result, {
				...project, name: input.title || management.contentId, description: input.excerpt,
				management: { ...management, manifestCommit: result.pendingCommit || management.manifestCommit, untitled: !input.title, excerpt: input.excerpt, coverUrl: input.coverRef,
					sourceVisibility: input.sourceVisibility, publicationStatus: input.publicationStatus,
					tags: selectedTags.map(({ id, displayName }) => ({ id, displayName })),
				},
			});
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: t('Project update unavailable'),
			);
		} finally {
			saving.current = false;
			setBusy(false);
		}
	};

	return (
		<div className='ui-stack' data-gap='md'>
			{error && (
				<p className='ui-message' data-tone='error' role='alert'>
					{error}
				</p>
			)}
			<div
				className='ui-card ui-toolbar'
				data-padding='sm'
				data-justify='between'
			>
				<span>
					<strong>{kind === 'article' ? t('Article') : t('Book')}</strong> ·{' '}
					{management.sourceFormat === 'latex'
						? 'LaTeX'
						: management.sourceFormat === 'markdown'
							? 'Markdown'
							: 'Typst'}
				</span>
				<span className='ui-meta'>{project.repositoryLabel}</span>
			</div>
			<label className='ui-field'>
				<span className='ui-field-label'>{t('Project Name')}</span>
				<input
					className='ui-field-control'
					maxLength={180}
					placeholder={management.contentId}
					disabled={blocked}
					value={title}
					onChange={(event) => setTitle(event.target.value)}
				/>
			</label>
			<label className='ui-field'>
				<span className='ui-field-label'>{t('Description')}</span>
				<textarea
					className='ui-field-control'
					maxLength={240}
					disabled={blocked}
					value={excerpt}
					onChange={(event) => setExcerpt(event.target.value)}
				/>
			</label>
			<div className='rinspace-project-edit-settings'>
				<label className='ui-field'>
					<span className='ui-field-label'>{t('Source visibility')}</span>
					<select
						className='ui-field-control'
						value={visibility}
						disabled={blocked}
						onChange={(event) =>
							setVisibility(event.target.value as 'private' | 'open')
						}
					>
						<option value='private'>{t('Private')}</option>
						<option value='open'>{t('Public')}</option>
					</select>
				</label>
				<label className='ui-field'>
					<span className='ui-field-label'>{t('Publication status')}</span>
					<select
						className='ui-field-control'
						value={publicationStatus}
						disabled={blocked}
						onChange={(event) =>
							setPublicationStatus(event.target.value as 'draft' | 'published')
						}
					>
						<option value='draft'>{t('Draft')}</option>
						<option value='published'>{t('Published')}</option>
					</select>
				</label>
			</div>
			<div className='ui-field'>
				<span className='ui-field-label'>{t('Cover image')}</span>
				<RinspaceCoverField
					actorId={actorId}
					disabled={blocked || !actorId}
					kind={kind}
					value={coverRef}
					onChange={setCoverRef}
					onBusyChange={setBusy}
				/>
			</div>
			<RinspaceTagPicker
				actorId={actorId}
				disabled={blocked}
				value={selectedTags}
				onChange={setSelectedTags}
			/>
			<div className='ui-actions' data-variant='modal'>
				<button
					type='button'
					className='button secondary'
					disabled={blocked}
					onClick={onClose}
				>
					{t('Cancel')}
				</button>
				<button
					type='button'
					className='button primary'
					disabled={blocked || !actorId || (publicationStatus === 'published' && !title.trim())}
					onClick={() => void save()}
				>
					{blocked ? busyLabel || t('Saving...') : publishSource
						? publicationStatus === 'published' ? t('Publish') : t('Save Draft')
						: t('Save changes')}
				</button>
			</div>
		</div>
	);
};

export default RinspaceProjectEdit;
