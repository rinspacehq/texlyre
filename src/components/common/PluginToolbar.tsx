// src/components/common/PluginToolbar.tsx
import type React from 'react';
import {
	useMemo,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import { renderToString } from 'react-dom/server';

import { t } from '@/i18n';
import { hiddenToolbarItems } from './toolbarFit';
import { useWheelScroll } from '../../hooks/useWheelScroll';
import { MoreHorizontalIcon } from './Icons';
import PositionedDropdown from './PositionedDropdown';

export interface ToolbarButton {
	key: string;
	label: string;
	icon?: string;
}

export type ToolbarEntry =
	| ToolbarButton
	| { type: 'split' }
	| { type: 'space' };

interface PluginToolbarProps {
	items: ToolbarEntry[];
	onRun: (key: string) => void;
	disabled?: boolean;
	protectedTailGroups?: number;
	priorityKeys?: readonly string[];
}

const OVERFLOW_KEY = 'toolbar-overflow';
const groupKey = (items: ToolbarButton[]): string =>
	items.map((item) => item.key).join('-') || 'empty';

const splitGroups = (
	entries: ToolbarEntry[],
): { groups: ToolbarButton[][]; tail: ToolbarEntry[] } => {
	let tailStart = entries.length;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if ('type' in entry && entry.type === 'space') {
			tailStart = i;
			break;
		}
	}

	const groups: ToolbarButton[][] = [];
	let current: ToolbarButton[] = [];

	for (const entry of entries.slice(0, tailStart)) {
		if ('type' in entry) {
			if (current.length > 0) groups.push(current);
			current = [];
		} else {
			current.push(entry);
		}
	}
	if (current.length > 0) groups.push(current);

	return { groups, tail: entries.slice(tailStart) };
};

const PluginToolbar: React.FC<PluginToolbarProps> = ({
	items,
	onRun,
	disabled,
	protectedTailGroups = 0,
	priorityKeys,
}) => {
	const toolbarRef = useRef<HTMLDivElement>(null);
	const setToolbarRef = useWheelScroll(toolbarRef);
	const overflowButtonRef = useRef<HTMLButtonElement>(null);
	const [hidden, setHidden] = useState<Set<string>>(new Set());
	const [overflowOpen, setOverflowOpen] = useState(false);
	const overflowIcon = useMemo(() => renderToString(<MoreHorizontalIcon />), []);
	const { groups, tail } = useMemo(() => splitGroups(items), [items]);

	useLayoutEffect(() => {
		const el = toolbarRef.current;
		if (!el) return;
		const measure = () => {
			const button = el.querySelector<HTMLElement>('[data-item]');
			if (!button || el.clientWidth <= 0) return;
			const style = getComputedStyle(el);
			const split = el.querySelector<HTMLElement>('.ui-toolbar-separator');
			const splitStyle = split && getComputedStyle(split);
			const px = (value: string) => parseFloat(value) || 0;
			const next = hiddenToolbarItems(groups, tail, {
				available: el.clientWidth - px(style.paddingLeft) - px(style.paddingRight),
				button: button.getBoundingClientRect().width,
				separator: split && splitStyle
					? split.getBoundingClientRect().width + px(splitStyle.marginLeft) + px(splitStyle.marginRight)
					: 0,
				gap: px(style.columnGap),
			}, priorityKeys, protectedTailGroups);
			setHidden(previous => previous.size === next.size &&
				[...previous].every(key => next.has(key)) ? previous : next);
			if (!next.size) setOverflowOpen(false);
		};

		const observer = new ResizeObserver(measure);
		observer.observe(el);
		// A density change can resize the controls without resizing the pane.
		const lastButton = el.querySelector<HTMLElement>(':scope > button:last-of-type');
		if (lastButton) observer.observe(lastButton);
		measure();
		return () => observer.disconnect();
	}, [groups, tail, priorityKeys, protectedTailGroups]);

	const collapsedGroups = groups.map(group => group.filter(item => hidden.has(item.key)))
		.filter(group => group.length);
	const visibleGroups = groups.map(group => group.filter(item => !hidden.has(item.key)))
		.filter(group => group.length);

	const renderButton = (
		item: ToolbarButton,
		icon = item.icon,
		onClick: (event: React.MouseEvent) => void = () => onRun(item.key),
		buttonRef?: React.Ref<HTMLButtonElement>,
	) => (
		<button
			key={item.key}
			ref={buttonRef}
			type='button'
			className='ui-icon-button'
			data-variant='subtle'
			data-item={item.key}
			title={item.label}
			aria-label={item.label}
			aria-expanded={item.key === OVERFLOW_KEY ? overflowOpen : undefined}
			disabled={disabled}
			onMouseDown={(event) => event.preventDefault()}
			onClick={onClick}
		>
			<i
				className='ui-icon'
				/* biome-ignore lint/security/noDangerouslySetInnerHtml: Icons are trusted pre-rendered SVG strings. */
				dangerouslySetInnerHTML={{ __html: icon || '' }}
			/>
		</button>
	);

	const runOverflowItem = (key: string) => {
		const trigger = toolbarRef.current?.querySelector<HTMLElement>(
			`[data-item="${OVERFLOW_KEY}"]`,
		);
		const original = trigger?.dataset.item;
		if (trigger) trigger.dataset.item = key;
		setOverflowOpen(false);
		onRun(key);
		queueMicrotask(() => {
			if (!trigger) return;
			if (original) trigger.dataset.item = original;
			else delete trigger.dataset.item;
		});
	};

	return (
		<div
			ref={setToolbarRef}
			className='ui-toolbar scroll-x'
			data-role='plugin'
			data-gap='tight'
		>
			{visibleGroups.map((group, idx) => (
				<span key={`group-${groupKey(group)}`} style={{ display: 'contents' }}>
					{idx > 0 && <span className='ui-toolbar-separator' />}
					{group.map((item) => renderButton(item))}
				</span>
			))}

			{collapsedGroups.length > 0 && (
				<>
					{visibleGroups.length > 0 && (
						<span className='ui-toolbar-separator' />
					)}
					{renderButton(
						{ key: OVERFLOW_KEY, label: t('More'), icon: overflowIcon },
						overflowIcon,
						(event) => {
							event.stopPropagation();
							setOverflowOpen((open) => !open);
						},
						overflowButtonRef,
					)}
				</>
			)}

			{tail.map((entry) =>
				'type' in entry ? (
					<span
						key={`tail-${entry.type}`}
						className={
							entry.type === 'split'
								? 'ui-toolbar-separator'
								: 'ui-toolbar-spacer'
						}
					/>
				) : (
					renderButton(entry)
				),
			)}

			<PositionedDropdown
				isOpen={overflowOpen && collapsedGroups.length > 0}
				triggerElement={overflowButtonRef.current}
				align='left'
				onClose={() => setOverflowOpen(false)}
			>
				{collapsedGroups.map((group, groupIdx) => (
					<div key={`section-${groupKey(group)}`}>
						<div className='ui-menu-section' data-gap='none'>
							{group.map((item) => (
								<button
									key={item.key}
									type='button'
									className='ui-menu-item'
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => runOverflowItem(item.key)}
								>
									<span
										className='ui-icon'
										/* biome-ignore lint/security/noDangerouslySetInnerHtml: Trusted pre-rendered icon. */
										dangerouslySetInnerHTML={{ __html: item.icon || '' }}
									/>
									<span>{item.label}</span>
								</button>
							))}
						</div>
						{groupIdx < collapsedGroups.length - 1 && (
							<div className='ui-menu-divider' />
						)}
					</div>
				))}
			</PositionedDropdown>
		</div>
	);
};

export default PluginToolbar;
