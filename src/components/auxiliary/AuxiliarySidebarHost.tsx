import type React from 'react';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { useAuxiliarySidebar } from '../../hooks/useAuxiliarySidebar';
import ResizablePanel from '../common/ResizablePanel';

interface AuxiliarySidebarHostProps {
	width: number;
	onResize(width: number): void;
}

const AuxiliaryPanelSlot: React.FC<{
	id: string;
	label: string;
	selected: boolean;
	onTarget(id: string, target: HTMLDivElement | null): void;
}> = ({ id, label, selected, onTarget }) => {
	const setTarget = useCallback(
		(target: HTMLDivElement | null) => onTarget(id, target),
		[id, onTarget],
	);

	return (
		<div
			id={`auxiliary-panel-${id}`}
			ref={setTarget}
			className='auxiliary-panel-slot'
			role='region'
			aria-label={label}
			hidden={!selected}
		/>
	);
};

const AuxiliarySidebarHost: React.FC<AuxiliarySidebarHostProps> = ({
	width,
	onResize,
}) => {
	const { panels, activePanelId, setPanelTarget } =
		useAuxiliarySidebar();

	const hostRef = useRef<HTMLElement | null>(null);
	const [toolbarBottom, setToolbarBottom] = useState<number>();
	useLayoutEffect(() => {
		const host = hostRef.current;
		const toolbar = host?.parentElement?.querySelector<HTMLElement>('[data-auxiliary-toolbar]');
		if (!toolbar) return;
		const measure = () => {
			const bottom = toolbar.getBoundingClientRect().bottom;
			setToolbarBottom(bottom > 0 ? bottom : undefined);
		};
		measure();
		const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
		observer?.observe(toolbar);
		if (toolbar.parentElement) observer?.observe(toolbar.parentElement);
		window.addEventListener('resize', measure);
		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', measure);
		};
	}, [panels.length]);

	if (panels.length === 0) return null;

	return (
		<aside
			ref={hostRef}
			style={toolbarBottom === undefined ? undefined : { '--auxiliary-toolbar-bottom': `${toolbarBottom}px` } as React.CSSProperties}
			className='auxiliary-sidebar'
			data-expanded={activePanelId ? 'true' : 'false'}
			aria-label={t('Tools')}
		>
			<ResizablePanel
				direction='horizontal'
				alignment='start'
				width={width}
				minWidth={280}
				maxWidth={600}
				maintainAlignment={true}
				collapsed={!activePanelId}
				collapsible={false}
				onResize={onResize}
				className='auxiliary-sidebar-content'
			>
				{panels.map((panel) => {
					const selected = panel.id === activePanelId;
					return (
						<AuxiliaryPanelSlot
							key={panel.id}
							id={panel.id}
							label={panel.label}
							selected={selected}
							onTarget={setPanelTarget}
						/>
					);
				})}
			</ResizablePanel>
		</aside>
	);
};

export default AuxiliarySidebarHost;
