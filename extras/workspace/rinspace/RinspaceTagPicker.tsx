// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useId, useRef, useState } from 'react';
import { CloseIcon, PlusIcon, SearchIcon } from '@/components/common/Icons';
import { t } from '@/i18n';
import {
	type BindableTag,
	searchBindableTags,
} from './RinspaceProjectCreation';
import './RinspaceTagPicker.css';

const MAX_TAGS = 6;
const MAX_PARENTS = 12;

interface Props {
	actorId: string;
	disabled: boolean;
	value: BindableTag[];
	onChange(tags: BindableTag[]): void;
	initialQuery?: string;
	inputRef?: React.RefObject<HTMLInputElement | null>;
	onCreate?(name: string): void;
}

function matchesName(tag: BindableTag, term: string) {
	return tag.displayName.toLowerCase() === term.toLowerCase();
}

export default function RinspaceTagPicker({
	actorId,
	disabled,
	value,
	onChange,
	inputRef,
	initialQuery = '',
	onCreate,
}: Props) {
	const inputId = useId();
	const hintId = useId();
	const local = useRef<HTMLInputElement>(null);
	const input = inputRef ?? local;
	const [query, setQuery] = useState(initialQuery);
	const [matches, setMatches] = useState<BindableTag[] | null>(null);
	const [failed, setFailed] = useState(false);
	const term = query.trim();
	const length = Array.from(term).length;
	const valid = length >= 2 && length <= 80;
	const max = onCreate ? MAX_TAGS : MAX_PARENTS;
	const full = value.length >= max;
	const selected = new Set(value.map((tag) => tag.id));
	const exact = (tag: BindableTag) => matchesName(tag, term);
	const canCreate =
		onCreate &&
		matches &&
		!failed &&
		!full &&
		!matches.some(exact) &&
		!value.some(exact);

	function changeQuery(next: string) {
		setQuery(next);
		if (term !== next.trim()) {
			setMatches(null);
			setFailed(false);
		}
	}

	useEffect(() => {
		if (!actorId || !valid || disabled) return;
		const controller = new AbortController();
		const { signal } = controller;
		const timer = window.setTimeout(async () => {
			try {
				const tags = await searchBindableTags(term, signal, actorId);
				if (signal.aborted) return;
				setMatches(
					[...tags].sort(
						(a, b) =>
							Number(matchesName(b, term)) - Number(matchesName(a, term)),
					),
				);
				setFailed(false);
			} catch {
				if (!signal.aborted) setFailed(true);
			}
		}, 250);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [actorId, term, valid, disabled]);

	function add(tag: BindableTag) {
		if (disabled || full || selected.has(tag.id)) return;
		onChange([...value, tag]);
		changeQuery('');
		input.current?.focus({ preventScroll: true });
	}

	function hint() {
		if (length > 80) return t('Use at most 80 characters.');
		if (term && !valid) return t('Type at least 2 characters.');
		if (failed) return t('Tag search unavailable');
		if (full) return t('Remove a tag to add another.');
		if (!valid) return '';
		if (!matches) return t('Searching...');
		if (!matches.length && !onCreate) return t('No matching tags.');
		return '';
	}

	return (
		<div className='rinspace-tag-picker'>
			<div className='tag-picker-heading'>
				<label htmlFor={inputId}>
					{onCreate ? t('Tags') : t('Parent tags (optional)')}
				</label>
				<span>
					{value.length} / {max}
				</span>
			</div>
			<div className='tag-picker-field'>
				{value.map((tag) => (
					<button
						key={tag.id}
						type='button'
						disabled={disabled}
						aria-label={t('Remove {tag}', { tag: tag.displayName })}
						onClick={() => onChange(value.filter((item) => item.id !== tag.id))}
					>
						<span>{tag.displayName}</span>
						<CloseIcon />
					</button>
				))}
				<div className='tag-picker-input'>
					<SearchIcon />
					<input
						ref={input}
						id={inputId}
						type='search'
						aria-describedby={hintId}
						disabled={disabled}
						value={query}
						placeholder={
							onCreate ? t('Search or create a tag...') : t('Search Tags')
						}
						onChange={(event) => changeQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) {
								event.stopPropagation();
								return;
							}
							if (event.key === 'Escape' && query) {
								event.stopPropagation();
								changeQuery('');
							}
							if (event.key !== 'Enter') return;
							event.preventDefault();
							const same = matches?.filter(exact);
							if (same?.length === 1) add(same[0]);
						}}
					/>
				</div>
			</div>
			{matches && (matches.length > 0 || canCreate) && (
				<div className='tag-picker-results'>
					{canCreate && (
						<button
							type='button'
							className='tag-picker-new'
							disabled={disabled}
							onClick={() => onCreate?.(term)}
						>
							<PlusIcon />
							<span>{t('Create “{tag}”', { tag: term })}</span>
						</button>
					)}
					{matches.map((tag) => {
						const active = selected.has(tag.id);
						const scope =
							typeof tag.usageScope === 'string' ? tag.usageScope.trim() : '';
						return (
							<button
								key={tag.id}
								type='button'
								aria-pressed={active}
								disabled={disabled || (full && !active)}
								onClick={() =>
									active
										? onChange(value.filter((item) => item.id !== tag.id))
										: add(tag)
								}
							>
								<span>
									<strong>{tag.displayName}</strong>
									{scope && scope !== tag.displayName && (
										<small title={scope}>{scope}</small>
									)}
								</span>
								<span>{active ? t('Selected') : t('Add')}</span>
							</button>
						);
					})}
				</div>
			)}
			<div className='tag-picker-hint' id={hintId} role='status'>
				{hint()}
			</div>
		</div>
	);
}
