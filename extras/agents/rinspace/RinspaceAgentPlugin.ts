// SPDX-License-Identifier: AGPL-3.0-or-later
import { lazy } from 'react';

import { ChatIcon } from '@/components/common/Icons';
import type { AgentPlugin } from '@/plugins/PluginInterface';

const RinspaceAgentPanel = lazy(() => import('./RinspaceAgentPanel'));

const rinspaceAgentPlugin: AgentPlugin = {
	id: 'rinspace-agent',
	name: '琳',
	toolbarAction: { label: '琳', icon: ChatIcon },
	version: '0.1.0',
	type: 'agent',
	openPanelOnProjectLoad: false,
	keyboardCommand: event => {
		if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey || event.getModifierState?.('AltGraph')) return;
		return event.code === 'KeyI' ? 'actions' : event.code === 'KeyL' ? 'inline' : undefined;
	},
	isAvailable: (context) => context.mode === 'managed',
	renderPanel: RinspaceAgentPanel,
};

export default rinspaceAgentPlugin;
