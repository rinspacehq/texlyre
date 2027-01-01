// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import {
	type BindableTag,
	createTag,
	projectCreationCapability,
	retryTagOperation,
	RinspaceRequestError,
	searchBindableTags,
	type TagCandidate,
	tagCandidates,
	type TagCreationOperation,
	tagOperation,
} from './RinspaceProjectCreation';
import RinspaceTagPicker from './RinspaceTagPicker';

interface Props {
	actorId: string;
	name: string;
	disabled: boolean;
	onCancel(): void;
	onAdded(tag: BindableTag): void;
}

export default function RinspaceInlineTag({
	actorId,
	name,
	disabled,
	onCancel,
	onAdded,
}: Props) {
	const [scope, setScope] = useState('');
	const [parents, setParents] = useState<BindableTag[]>([]);
	const [candidates, setCandidates] = useState<TagCandidate[] | null>(null);
	const [operation, setOperation] = useState<TagCreationOperation>();
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const [conflict, setConflict] = useState(false);
	const request = useRef<AbortController | null>(null);
	const intent = useRef<{ body: string; key: string } | null>(null);
	const description = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		description.current?.focus({ preventScroll: true });
		return () => request.current?.abort();
	}, []);

	const needsCheck = !candidates && !error;
	useEffect(() => {
		if (!needsCheck) return;
		const controller = new AbortController();
		const { signal } = controller;
		const check = async () => {
			try {
				const capability = await projectCreationCapability(signal, actorId);
				if (signal.aborted) return;
				if (!capability.tagCreationEnabled) throw new Error();
				const matches = await tagCandidates(name, signal, actorId);
				if (signal.aborted) return;
				setCandidates(matches);
				if (conflict && !matches.length)
					setError(t('This Tag is not yet bindable. Wait for activation.'));
			} catch {
				if (!signal.aborted) setError(t('Tag creation unavailable'));
			}
		};
		void check();
		return () => controller.abort();
	}, [actorId, name, needsCheck, conflict]);

	// A successful POST only accepts the operation. Never publish a provisional ID.
	const waiting =
		operation &&
		!['failed', 'reconciliation_required'].includes(operation.state);
	useEffect(() => {
		if (!operation || !waiting || disabled) return;
		const controller = new AbortController();
		const { signal } = controller;
		let timer: number;
		let attempt = 0;
		const poll = async () => {
			try {
				const result = await tagOperation(
					operation.operationId,
					signal,
					actorId,
				);
				if (signal.aborted) return;
				if (result.operationId !== operation.operationId) throw new Error();
				if (result.state === 'active') {
					const id = result.tagId;
					if (!id || !Number.isSafeInteger(id) || id < 1) throw new Error();
					onAdded({
						id: String(id),
						displayName: name,
						usageScope: scope.trim(),
						parentTagIds: parents.map((parent) => parent.id),
					});
					return;
				}
				if (
					result.state === 'failed' ||
					result.state === 'reconciliation_required'
				) {
					setOperation(result);
					setError(t('Tag creation needs attention'));
					return;
				}
				setError('');
			} catch {
				if (signal.aborted) return;
				setError(t('Tag operation unavailable'));
			}
			timer = window.setTimeout(
				() => void poll(),
				Math.min(8000, 1000 * 2 ** attempt++),
			);
		};
		void poll();
		return () => {
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [actorId, disabled, name, onAdded, operation, parents, scope, waiting]);

	const submit = async (candidate?: TagCandidate) => {
		if (request.current || disabled || !candidates || waiting) return;
		const controller = new AbortController();
		request.current = controller;
		const { signal } = controller;
		setBusy(true);
		setError('');
		try {
			if (candidate) {
				const tags = await searchBindableTags(
					candidate.displayName,
					signal,
					actorId,
				);
				const found = tags.find((tag) => tag.id === String(candidate.id));
				if (signal.aborted) return;
				if (found) onAdded(found);
				else setError(t('This Tag is not yet bindable. Wait for activation.'));
				return;
			}
			if (operation?.retryable) {
				const result = await retryTagOperation(
					operation.operationId,
					signal,
					actorId,
				);
				if (result.operationId !== operation.operationId) throw new Error();
				if (!signal.aborted)
					setOperation({ operationId: result.operationId, state: 'pending' });
				return;
			}
			if (operation || !scope.trim()) return;
			const parentTagIds = parents.map((parent) => Number(parent.id));
			if (parentTagIds.some((id) => !Number.isSafeInteger(id) || id < 1)) {
				setError(t('Tag is unavailable'));
				return;
			}
			const input = {
				displayName: name,
				usageScope: scope.trim(),
				parentTagIds,
			};
			const body = JSON.stringify(input);
			if (intent.current?.body !== body)
				intent.current = { body, key: `editor-tag-${crypto.randomUUID()}` };
			const result = await createTag(
				{ ...input, idempotencyKey: intent.current.key },
				signal,
				actorId,
			);
			if (!signal.aborted)
				setOperation({ operationId: result.operationId, state: 'pending' });
		} catch (cause) {
			if (signal.aborted) return;
			if (
				cause instanceof RinspaceRequestError &&
				cause.code === 'tag_name_context_conflict' &&
				!operation &&
				!candidate
			) {
				setCandidates(null);
				setConflict(true);
			} else setError(t('Tag creation unavailable'));
		} finally {
			request.current = null;
			if (!signal.aborted) setBusy(false);
		}
	};

	const blocked = disabled || busy || Boolean(operation);
	const duplicate = candidates?.some(
		(item) =>
			(!item.parentTagIds.length && !parents.length) ||
			item.parentTagIds.some((id) =>
				parents.some((parent) => String(id) === parent.id),
			),
	);
	return (
		<div
			className='rinspace-publication tag-create'
			onKeyDown={(event) => {
				if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
					event.stopPropagation();
					if (!busy) onCancel();
				}
			}}
		>
			<div className='publication-details'>
				<strong className='tag-create-title'>
					{t('Create “{tag}”', { tag: name })}
				</strong>
				{!operation && candidates && candidates.length > 0 && (
					<>
						<span>{t('Matching Tags already exist. Choose one:')}</span>
						<div className='rinspace-tag-picker'>
							<div className='tag-picker-results'>
								{candidates.map((candidate) => (
									<button
										type='button'
										key={candidate.id}
										disabled={blocked}
										onClick={() => void submit(candidate)}
									>
										<span>
											{candidate.displayName}
											<small>{candidate.usageScope}</small>
										</span>
										<span>{t('Add')}</span>
									</button>
								))}
							</div>
						</div>
					</>
				)}
				{!operation && (
					<>
						<label>
							<span>{t('Usage scope')}</span>
							<textarea
								ref={description}
								className='ui-field-control'
								rows={2}
								value={scope}
								maxLength={2000}
								placeholder={t('Which topics belong under this tag?')}
								disabled={blocked}
								onChange={(event) => setScope(event.target.value)}
							/>
						</label>
						<RinspaceTagPicker
							actorId={actorId}
							disabled={blocked}
							value={parents}
							onChange={setParents}
						/>
					</>
				)}
				{error && (
					<div className='tag-create-error' role='alert'>
						{error}
					</div>
				)}
				{waiting && (
					<span role='status'>
						{t('Tag creation is pending. It will be added when active.')}
					</span>
				)}
			</div>
			<div className='publication-footer'>
				<div className='publication-actions'>
					<button
						type='button'
						className='button secondary'
						disabled={busy}
						onClick={onCancel}
					>
						{t('Back to tags')}
					</button>
					{!candidates && error ? (
						<button
							type='button'
							className='button secondary'
							onClick={() => setError('')}
						>
							{t('Retry')}
						</button>
					) : (
						(!operation || operation.retryable) && (
							<button
								type='button'
								className='button primary'
								disabled={
									disabled ||
									busy ||
									!candidates ||
									!scope.trim() ||
									duplicate ||
									Boolean(waiting)
								}
								onClick={() => void submit()}
							>
								{busy
									? t('Creating...')
									: operation
										? t('Retry Tag creation')
										: t('Create and add')}
							</button>
						)
					)}
				</div>
			</div>
		</div>
	);
}
