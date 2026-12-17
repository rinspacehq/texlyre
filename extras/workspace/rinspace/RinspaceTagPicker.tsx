// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useId, useRef, useState } from 'react';
import { CloseIcon } from '@/components/common/Icons';
import { t } from '@/i18n';
import { type BindableTag, searchBindableTags } from './RinspaceProjectCreation';
import './RinspaceTagPicker.css';

const MAX_TAGS = 6;
const MIN_CHARS = 2;
const MAX_CHARS = 80;

interface Props {
	actorId: string;
	disabled: boolean;
	value: BindableTag[];
	onChange(tags: BindableTag[]): void;
}

export default function RinspaceTagPicker({ actorId, disabled, value, onChange }: Props) {
	const inputId = useId();
	const hintId = useId();
	const input = useRef<HTMLInputElement>(null);
	const [query, setQuery] = useState('');
	const [matches, setMatches] = useState<BindableTag[] | null>(null);
	const [failed, setFailed] = useState(false);
	const term = query.trim();
	// The server counts Unicode code points, not UTF-16 code units.
	const length = Array.from(term).length;
	const valid = length >= MIN_CHARS && length <= MAX_CHARS;
	const full = value.length >= MAX_TAGS;
	const selected = new Set(value.map(tag => tag.id));

	function changeQuery(next: string) {
		setQuery(next);
		if (term !== next.trim()) {
			setMatches(null);
			setFailed(false);
		}
	}

	useEffect(() => {
		if (!actorId || !valid) return;
		const controller = new AbortController();
		const { signal } = controller;
		const timer = window.setTimeout(async () => {
			try {
				const tags = await searchBindableTags(term, signal, actorId);
				if (signal.aborted) return;
				const exact = (tag: BindableTag) => tag.displayName.toLowerCase() === term.toLowerCase();
				setMatches([...tags.filter(exact), ...tags.filter(tag => !exact(tag))]);
			} catch {
				if (!signal.aborted) setFailed(true);
			}
		}, 250);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [actorId, term, valid]);

	function remove(id: string) {
		onChange(value.filter(tag => tag.id !== id));
	}

	function add(tag: BindableTag) {
		if (disabled || full || selected.has(tag.id)) return;
		onChange([...value, tag]);
		changeQuery('');
		input.current?.focus({ preventScroll: true });
	}

	function hint() {
		if (length > MAX_CHARS) return t('Use at most 80 characters.');
		if (term && !valid) return t('Type at least 2 characters.');
		if (failed) return t('Tag search unavailable');
		if (full) return t('Remove a tag to add another.');
		if (!valid) return '';
		if (!matches) return t('Searching...');
		if (!matches.length) return t('No matching tags.');
		return t('Matching tags: {total}', { total: matches.length });
	}

	return (
		<div className='rinspace-tag-picker'>
			<div className='tag-picker-heading'>
				<label htmlFor={inputId}>{t('Tags')}</label>
				<span>{t('Selected Tags')} {value.length} / {MAX_TAGS}</span>
			</div>
			{value.length > 0 && (
				<div className='tag-picker-selected'>
					{value.map(tag => (
						<button key={tag.id} type='button' disabled={disabled}
							aria-label={t('Remove {tag}', { tag: tag.displayName })}
							onClick={() => remove(tag.id)}>
							<span>{tag.displayName}</span><CloseIcon />
						</button>
					))}
				</div>
			)}
			<input ref={input} id={inputId} type='search' className='ui-field-control'
				aria-describedby={hintId} disabled={disabled} value={query}
				placeholder={t('Search tags (at least 2 characters)')}
				onChange={event => changeQuery(event.target.value)}
				onKeyDown={event => {
					if (event.nativeEvent.isComposing || event.key !== 'Enter') return;
					event.preventDefault();
					const first = matches?.[0];
					if (first) add(first);
				}}
			/>
			{matches && matches.length > 0 && (
				<div className='tag-picker-results'>
					{matches.map(tag => {
						const active = selected.has(tag.id);
						const scope = typeof tag.usageScope === 'string' ? tag.usageScope.trim() : '';
						return (
							<button key={tag.id} type='button' aria-pressed={active}
								disabled={disabled || (full && !active)}
								onClick={() => active ? remove(tag.id) : add(tag)}>
								<span>
									<strong>{tag.displayName}</strong>
									{scope && scope !== tag.displayName && <small title={scope}>{scope}</small>}
								</span>
								<span>{active ? t('Selected') : t('Add')}</span>
							</button>
						);
					})}
				</div>
			)}
			<div className='tag-picker-hint' id={hintId} role='status'>{hint()}</div>
		</div>
	);
}
