// SPDX-License-Identifier: AGPL-3.0-or-later
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { CheckIcon, GlobeIcon, LockIcon } from '@/components/common/Icons';
import { t } from '@/i18n';
import './RinspaceProjectEdit.css';
import RinspaceTagPicker from './RinspaceTagPicker';
import RinspacePublicationMeta from './RinspacePublicationMeta';
import RinspaceInlineTag from './RinspaceInlineTag';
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
	onSaved(
		result: ProjectManagementResult,
		acceptedProject?: WorkspaceCatalogProject,
	): void | Promise<void>;
	beforeSave?(
		input: ProjectManagementIntent,
		signal: AbortSignal,
	): Promise<Partial<ProjectManagementIntent>>;
	publishSource?: boolean;
	appWriter?: boolean;
	onBusyChange?(busy: boolean): void;
	busyLabel?: string;
	disabled?: boolean;
	saveProject?(
		input: ProjectManagementIntent,
		signal: AbortSignal,
	): Promise<ProjectManagementResult>;
}

const RinspaceProjectEdit: React.FC<Props> = ({
	project,
	onClose,
	onSaved,
	beforeSave,
	publishSource,
	appWriter,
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
	const [creatingTag, setCreatingTag] = useState('');
	const [previousSearch, setPreviousSearch] = useState('');
	const tagInput = useRef<HTMLInputElement>(null);
	const finishTag = useCallback(
		(tag?: BindableTag) => {
			if (tag)
				setSelectedTags((current) =>
					current.some((item) => item.id === tag.id)
						? current
						: [...current, tag],
				);
			setPreviousSearch(tag ? '' : creatingTag);
			setCreatingTag('');
			requestAnimationFrame(() => tagInput.current?.focus());
		},
		[creatingTag],
	);
	const [cropping, setCropping] = useState(false);
	const group = useId();
	const saving = useRef(false);
	const blocked = busy || disabled;
	// Drafts have two explicit actions in the app. Keep unpublishing behind
	// the existing status choice for works that are already public.
	const draftActions = appWriter && publishSource && management?.publicationStatus === 'draft';
	const canSave = (status: ProjectManagementIntent['publicationStatus']) =>
		Boolean(actorId && !blocked && !creatingTag && !cropping && (status === 'draft' || title.trim()));
	useEffect(() => {
		onBusyChange?.(busy);
	}, [busy, onBusyChange]);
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

	if (creatingTag) {
		return (
			<RinspaceInlineTag
				actorId={actorId}
				name={creatingTag}
				disabled={blocked}
				onCancel={() => finishTag()}
				onAdded={finishTag}
			/>
		);
	}

	const save = async (status: ProjectManagementIntent['publicationStatus']) => {
		if (!canSave(status) || saving.current) return;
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
				publicationStatus: status,
				tagIds: selectedTags.map((tag) => tag.id),
			};
			const source = await beforeSave?.(input, controller.signal);
			const prepared = { ...input, ...source };
			const result = saveProject
				? await saveProject(prepared, controller.signal)
				: await updateProject(project.id, prepared, controller.signal, actorId);
			await onSaved(result, {
				...project,
				name: input.title || management.contentId,
				description: input.excerpt,
				management: {
					...management,
					manifestCommit: result.pendingCommit || management.manifestCommit,
					untitled: !input.title,
					excerpt: input.excerpt,
					coverUrl: input.coverRef,
					sourceVisibility: input.sourceVisibility,
					publicationStatus: input.publicationStatus,
					tags: selectedTags.map(({ id, displayName }) => ({
						id,
						displayName,
					})),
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
		<div className='rinspace-publication' data-kind={kind} data-draft-actions={draftActions || undefined}>
			<div className='publication-details'>
				{!publishSource && <RinspacePublicationMeta project={project} />}
				<div className='publication-summary' data-cropping={cropping}>
					<div className='publication-text'>
						<label>
							<span>{publishSource ? t('Title') : t('Project Name')}</span>
							<input
								className='ui-field-control publication-title'
								maxLength={180}
								placeholder={management.contentId}
								required={publicationStatus === 'published'}
								disabled={blocked}
								value={title}
								onChange={(event) => setTitle(event.target.value)}
							/>
						</label>
						<label>
							<span>
								{t('Synopsis')}
								<small aria-hidden='true'>{excerpt.length} / 240</small>
							</span>
							<textarea
								className='ui-field-control'
								rows={3}
								maxLength={240}
								disabled={blocked}
								value={excerpt}
								onChange={(event) => setExcerpt(event.target.value)}
							/>
						</label>
					</div>
					<div className='publication-cover'>
						<span>{t('Cover image')}</span>
						<RinspaceCoverField
							actorId={actorId}
							disabled={blocked || !actorId}
							kind={kind}
							value={coverRef}
							onChange={setCoverRef}
							onBusyChange={setBusy}
							onCroppingChange={setCropping}
						/>
					</div>
				</div>
				<RinspaceTagPicker
					actorId={actorId}
					disabled={blocked || cropping}
					value={selectedTags}
					onChange={setSelectedTags}
					inputRef={tagInput}
					initialQuery={previousSearch}
					onCreate={setCreatingTag}
				/>
				<div className='publication-options'>
					<fieldset disabled={blocked}>
						<legend>{t('Source visibility')}</legend>
						<div>
							{(['private', 'open'] as const).map((choice) => (
								<label key={choice}>
									<input
										type='radio'
										name={`${group}-access`}
										checked={visibility === choice}
										onChange={() => setVisibility(choice)}
									/>
									<span>
										{choice === 'private' ? <LockIcon /> : <GlobeIcon />}
										{choice === 'private' ? t('Private') : t('Public')}
									</span>
								</label>
							))}
						</div>
					</fieldset>
					{!draftActions && <fieldset disabled={blocked}>
						<legend>{t('Publication status')}</legend>
						<div>
							{(['draft', 'published'] as const).map((choice) => (
								<label key={choice}>
									<input
										type='radio'
										name={`${group}-status`}
										checked={publicationStatus === choice}
										onChange={() => setPublicationStatus(choice)}
									/>
									<span>
										{publicationStatus === choice && <CheckIcon />}
										{choice === 'draft' ? t('Draft') : t('Published')}
									</span>
								</label>
							))}
						</div>
					</fieldset>}
				</div>
			</div>
			<div className='publication-footer'>
				{error && (
					<p className='ui-message' data-tone='error' role='alert'>
						{error}
					</p>
				)}
				<div className='publication-actions'>
					{draftActions ? (
						<button type='button' className='button secondary'
							disabled={!canSave('draft')} onClick={() => void save('draft')}>
							{t('Save Draft')}
						</button>
					) : (
						<button type='button' className='button secondary' disabled={blocked} onClick={onClose}>
							{t('Cancel')}
						</button>
					)}
					<button
						type='button'
						className='button primary'
						disabled={!canSave(draftActions ? 'published' : publicationStatus)}
						onClick={() => void save(draftActions ? 'published' : publicationStatus)}
					>
						{blocked
							? busyLabel || t('Saving...')
							: publishSource
								? draftActions || publicationStatus === 'published'
									? t('Publish')
									: t('Save Draft')
								: t('Save changes')}
					</button>
				</div>
			</div>
		</div>
	);
};

export default RinspaceProjectEdit;
