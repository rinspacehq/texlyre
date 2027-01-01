// SPDX-License-Identifier: AGPL-3.0-or-later
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { CloseIcon, UploadIcon } from '@/components/common/Icons';
import { t } from '@/i18n';
import RinspaceCoverCrop from './RinspaceCoverCrop';
import { MAX_COVER_INPUT_BYTES } from './RinspaceCoverCropGeometry';
import {
	uploadProjectCover,
	type ProjectKind,
} from './RinspaceProjectCreation';

interface Props {
	actorId: string;
	disabled?: boolean;
	kind: ProjectKind;
	value: string;
	onChange(value: string): void;
	onBusyChange?(busy: boolean): void;
	onCroppingChange?(cropping: boolean): void;
}
const accepted = ['image/png', 'image/jpeg', 'image/webp'];

const RinspaceCoverField: React.FC<Props> = ({
	actorId,
	disabled = false,
	kind,
	value,
	onChange,
	onBusyChange,
	onCroppingChange,
}) => {
	const inputRef = useRef<HTMLInputElement>(null);
	const field = useRef<HTMLDivElement>(null);
	const objectURL = useRef('');
	const [pending, setPending] = useState('');
	const [dragging, setDragging] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	useEffect(
		() => () => {
			if (objectURL.current) URL.revokeObjectURL(objectURL.current);
		},
		[],
	);
	useEffect(() => {
		if (pending && onCroppingChange) {
			field.current
				?.querySelector<HTMLButtonElement>('.rinspace-cover-crop-preview')
				?.focus({ preventScroll: true });
		}
	}, [pending, onCroppingChange]);
	const choose = (file?: File) => {
		if (!file || busy || disabled) return;
		if (
			!accepted.includes(file.type) ||
			file.size === 0 ||
			file.size > MAX_COVER_INPUT_BYTES
		) {
			setError(t('Choose a PNG, JPEG or WebP image under 20 MiB.'));
			return;
		}
		if (objectURL.current) URL.revokeObjectURL(objectURL.current);
		objectURL.current = URL.createObjectURL(file);
		setPending(objectURL.current);
		onCroppingChange?.(true);
		setError('');
	};
	const closePending = () => {
		if (objectURL.current) URL.revokeObjectURL(objectURL.current);
		objectURL.current = '';
		setPending('');
		onCroppingChange?.(false);
		if (onCroppingChange)
			requestAnimationFrame(() =>
				field.current
					?.querySelector<HTMLButtonElement>('.rinspace-cover-dropzone')
					?.focus({ preventScroll: true }),
			);
	};
	const setWorking = (next: boolean) => {
		setBusy(next);
		onBusyChange?.(next);
	};
	return (
		<div
			ref={field}
			className='ui-stack rinspace-cover-field'
			onKeyDown={(event) => {
				if (pending && onCroppingChange && event.key === 'Escape') {
					event.stopPropagation();
					if (!busy) closePending();
				}
			}}
			data-gap='sm'
			onPaste={(event) => {
				const file = [...event.clipboardData.files].find((entry) =>
					accepted.includes(entry.type),
				);
				if (file) {
					event.preventDefault();
					choose(file);
				}
			}}
		>
			{!pending && (
				<button
					type='button'
					className='rinspace-cover-dropzone'
					aria-label={value ? t('Replace cover image') : t('Add a cover image')}
					data-preview={Boolean(value && onCroppingChange)}
					data-dragging={dragging ? 'true' : 'false'}
					disabled={disabled || busy}
					onClick={() => inputRef.current?.click()}
					onDragEnter={(event) => {
						event.preventDefault();
						setDragging(true);
					}}
					onDragOver={(event) => event.preventDefault()}
					onDragLeave={() => setDragging(false)}
					onDrop={(event) => {
						event.preventDefault();
						setDragging(false);
						choose(event.dataTransfer.files[0]);
					}}
				>
					{value && onCroppingChange && (
						<img src={value} alt={t('Current project cover')} />
					)}
					<strong>
						{onCroppingChange && <UploadIcon />}
						{value ? t('Replace cover image') : t('Add a cover image')}
					</strong>
				</button>
			)}
			<input
				ref={inputRef}
				className='rinspace-cover-file-input'
				disabled={disabled || busy}
				type='file'
				tabIndex={-1}
				aria-label={t('Cover image')}
				accept={accepted.join(',')}
				onChange={(event) => {
					choose(event.target.files?.[0]);
					event.target.value = '';
				}}
			/>
			{value && !pending && onCroppingChange && (
				<button
					type='button'
					className='publication-cover-remove'
					aria-label={t('Remove cover')}
					title={t('Remove cover')}
					disabled={disabled || busy}
					onClick={() => onChange('')}
				>
					<CloseIcon />
				</button>
			)}
			{value && !pending && !onCroppingChange && (
				<div className='rinspace-cover-current'>
					<img src={value} alt={t('Current project cover')} />
					<div className='ui-toolbar' data-justify='between'>
						<span className='ui-meta'>{t('Current cover')}</span>
						<button
							type='button'
							className='button secondary'
							disabled={disabled || busy}
							onClick={() => onChange('')}
						>
							{t('Remove cover')}
						</button>
					</div>
				</div>
			)}
			{pending && (
				<RinspaceCoverCrop
					imageURL={pending}
					kind={kind}
					onCancel={closePending}
					onUpload={async (cropped) => {
						const controller = new AbortController();
						setWorking(true);
						setError('');
						try {
							onChange(
								await uploadProjectCover(cropped, controller.signal, actorId),
							);
							closePending();
						} catch (cause) {
							setError(
								cause instanceof Error
									? cause.message
									: t('Cover upload failed'),
							);
						} finally {
							setWorking(false);
						}
					}}
				/>
			)}
			{error && (
				<p className='ui-message' data-tone='error' role='alert'>
					{error}
				</p>
			)}
		</div>
	);
};

export default RinspaceCoverField;
