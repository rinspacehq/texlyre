import type React from 'react';

import { useAuxiliarySidebar } from '../../hooks/useAuxiliarySidebar';

const AuxiliaryPanelToggle: React.FC<{ panelId: string }> = ({ panelId }) => {
	const { panels, activePanelId, activatePanel, closePanel } =
		useAuxiliarySidebar();
	const panel = panels.find((item) => item.id === panelId);
	if (!panel) return null;
	const open = activePanelId === panelId;
	const action = panel.toolbarAction;
	const Icon = action?.icon ?? panel.icon;

	return (
		<button
			id={`auxiliary-toggle-${panelId}`}
			type='button'
			className={action ? 'button primary editor-tab-action' : `ui-icon-button ${open ? 'active' : ''}`}
			data-variant={action ? undefined : 'subtle'}
			data-size={action ? undefined : 'sm'}
			aria-label={panel.label}
			aria-expanded={open}
			aria-controls={`auxiliary-panel-${panelId}`}
			title={panel.label}
			onClick={() => open ? closePanel() : activatePanel(panelId)}
		>
			<Icon />
			{action?.label}
		</button>
	);
};

export default AuxiliaryPanelToggle;
