import type React from 'react';

import { useAuxiliarySidebar } from '../../hooks/useAuxiliarySidebar';

const AuxiliaryPanelToggle: React.FC<{ panelId: string }> = ({ panelId }) => {
	const { panels, activePanelId, activatePanel, closePanel } =
		useAuxiliarySidebar();
	const panel = panels.find((item) => item.id === panelId);
	if (!panel) return null;
	const open = activePanelId === panelId;
	const Icon = panel.icon;

	return (
		<button
			id={`auxiliary-toggle-${panelId}`}
			type='button'
			className={`ui-icon-button ${open ? 'active' : ''}`}
			data-variant='subtle'
			data-size='sm'
			aria-label={panel.label}
			aria-expanded={open}
			aria-controls={`auxiliary-panel-${panelId}`}
			title={panel.label}
			onClick={() => open ? closePanel() : activatePanel(panelId)}
		>
			<Icon />
		</button>
	);
};

export default AuxiliaryPanelToggle;
