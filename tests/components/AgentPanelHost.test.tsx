// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import AgentPanelHost from '@src/components/agent/AgentPanelHost';
import type { AgentPlugin } from '@src/plugins/PluginInterface';
import type { HostContext } from '@src/workspace/contracts';

const mockGetAvailableAgents = jest.fn();
const mockGetProperty = jest.fn();
const mockSetProperty = jest.fn();
const mockRegisterProperty = jest.fn();

jest.mock('@src/plugins/PluginRegistry', () => ({
	pluginRegistry: { getAvailableAgents: (...args: unknown[]) => mockGetAvailableAgents(...args) },
}));

jest.mock('@src/hooks/useProperties', () => ({
	useProperties: () => ({
		isReady: true,
		getProperty: mockGetProperty,
		setProperty: mockSetProperty,
		registerProperty: mockRegisterProperty,
	}),
}));

jest.mock('@src/components/auxiliary/AuxiliaryPanelPortal', () => ({
	__esModule: true,
	default: ({
		children,
		open,
		onOpenChange,
	}: {
		children: React.ReactNode;
		open: boolean;
		onOpenChange: (open: boolean) => void;
	}) => (
		<div
			data-testid='agent-panel-shell'
			data-collapsed={String(!open)}
		>
			<button type='button' onClick={() => onOpenChange(!open)}>
				shell-collapse
			</button>
			{children}
		</div>
	),
}));

let nextInstance = 0;

const managedContext = (overrides: {
	actorId?: string;
	permissionEpoch?: string;
	workspaceId?: string;
	generation?: number;
} = {}): Extract<HostContext, { mode: 'managed' }> => ({
	mode: 'managed',
	identity: {
		actorId: overrides.actorId ?? 'actor-1',
		permissionEpoch: overrides.permissionEpoch ?? 'epoch-1',
	},
	binding: {
		repositoryId: 'repo-1',
		branchBindingId: 'branch-1',
		ref: 'refs/heads/main',
		workspaceId: overrides.workspaceId ?? 'workspace-1',
		generation: overrides.generation ?? 1,
		baseCommit: 'a'.repeat(40),
		objectFormat: 'sha1',
	},
	capabilities: ['read-source'],
});

beforeEach(() => {
	nextInstance = 0;
	mockGetProperty.mockReset();
	mockSetProperty.mockClear();
	mockRegisterProperty.mockClear();
	const Panel: AgentPlugin['renderPanel'] = ({
		context,
		projectId,
		invocation,
		collapsed,
		onCollapsedChange,
	}) => {
		const [instance] = useState(() => ++nextInstance);
		return (
			<div data-testid='agent-panel' data-instance={instance} data-command={invocation?.command}>
				{context.mode}:{projectId}
				<button type='button' onClick={() => onCollapsedChange?.(!collapsed)}>
					panel-collapse
				</button>
			</div>
		);
	};
	mockGetAvailableAgents.mockReset();
	mockGetAvailableAgents.mockReturnValue([{ renderPanel: Panel }]);
});

test('shares collapse state between the Agent header and the resizable shell', () => {
	render(<AgentPanelHost context={managedContext()} projectId='project-1' />);
	const shell = screen.getByTestId('agent-panel-shell');
	expect(shell).toHaveAttribute('data-collapsed', 'false');
	fireEvent.click(screen.getByRole('button', { name: 'panel-collapse' }));
	expect(shell).toHaveAttribute('data-collapsed', 'true');
	fireEvent.click(screen.getByRole('button', { name: 'shell-collapse' }));
	expect(shell).toHaveAttribute('data-collapsed', 'false');
});

test('waits for a click before mounting a manual Agent in every project', () => {
	mockGetProperty.mockReturnValue(true);
	const [plugin] = mockGetAvailableAgents();
	mockGetAvailableAgents.mockReturnValue([{ ...plugin, openPanelOnProjectLoad: false }]);
	const { rerender } = render(
		<AgentPanelHost context={managedContext()} projectId='project-1' />,
	);
	const shell = screen.getByTestId('agent-panel-shell');
	const toggle = screen.getByRole('button', { name: 'shell-collapse' });
	expect(shell).toHaveAttribute('data-collapsed', 'true');
	expect(screen.queryByTestId('agent-panel')).not.toBeInTheDocument();
	expect(mockGetProperty).not.toHaveBeenCalled();

	fireEvent.click(toggle);
	expect(shell).toHaveAttribute('data-collapsed', 'false');
	const instance = screen.getByTestId('agent-panel').dataset.instance;
	fireEvent.click(toggle);
	expect(shell).toHaveAttribute('data-collapsed', 'true');
	fireEvent.click(toggle);
	expect(screen.getByTestId('agent-panel').dataset.instance).toBe(instance);
	expect(mockSetProperty).not.toHaveBeenCalled();

	rerender(<AgentPanelHost context={managedContext()} projectId='project-2' />);
	expect(shell).toHaveAttribute('data-collapsed', 'true');
	expect(screen.queryByTestId('agent-panel')).not.toBeInTheDocument();
});

test('preserves one panel across equivalent contexts and remounts at every ownership boundary', () => {
	const { rerender } = render(
		<AgentPanelHost context={managedContext()} projectId='project-1' />,
	);
	const instance = () => screen.getByTestId('agent-panel').dataset.instance;
	let previous = instance();

	rerender(<AgentPanelHost context={managedContext()} projectId='project-1' />);
	expect(instance()).toBe(previous);

	for (const [context, projectId] of [
		[managedContext({ actorId: 'actor-2' }), 'project-1'],
		[managedContext({ actorId: 'actor-2', permissionEpoch: 'epoch-2' }), 'project-1'],
		[
			managedContext({
				actorId: 'actor-2',
				permissionEpoch: 'epoch-2',
				workspaceId: 'workspace-2',
			}),
			'project-1',
		],
		[
			managedContext({
				actorId: 'actor-2',
				permissionEpoch: 'epoch-2',
				workspaceId: 'workspace-2',
				generation: 2,
			}),
			'project-1',
		],
		[
			managedContext({
				actorId: 'actor-2',
				permissionEpoch: 'epoch-2',
				workspaceId: 'workspace-2',
				generation: 2,
			}),
			'project-2',
		],
	] as const) {
		rerender(<AgentPanelHost context={context} projectId={projectId} />);
		expect(instance()).not.toBe(previous);
		previous = instance();
	}
});

test('renders nothing when no Agent is available', () => {
	mockGetAvailableAgents.mockReturnValue([]);
	const { container } = render(
		<AgentPanelHost context={{ mode: 'local-unbound' }} projectId='local-project' />,
	);
	expect(container).toBeEmptyDOMElement();
});

test('does not alias ownership tuples containing delimiters', () => {
	const { rerender } = render(
		<AgentPanelHost
			context={managedContext({ actorId: 'actor' })}
			projectId='project:scope'
		/>,
	);
	const before = screen.getByTestId('agent-panel').dataset.instance;

	rerender(
		<AgentPanelHost
			context={managedContext({ actorId: 'scope:actor' })}
			projectId='project'
		/>,
	);
	expect(screen.getByTestId('agent-panel').dataset.instance).not.toBe(before);
});

test('lazy keyboard invocation stays inside its own panel key and ignores composition and repeats', () => {
	const [plugin] = mockGetAvailableAgents();
	mockGetAvailableAgents.mockReturnValue([{ ...plugin, openPanelOnProjectLoad: false,
		keyboardCommand: (e: KeyboardEvent) => e.ctrlKey && e.altKey && e.code === 'KeyI' ? 'actions' : undefined }]);
	const { rerender } = render(<AgentPanelHost context={managedContext()} projectId='one' />);
	const key = { code: 'KeyI', ctrlKey: true, altKey: true };
	fireEvent.keyDown(document, { ...key, isComposing: true });
	fireEvent.keyDown(document, { ...key, repeat: true });
	expect(screen.queryByTestId('agent-panel')).toBeNull();
	fireEvent.keyDown(document, key);
	expect(screen.getByTestId('agent-panel')).toHaveAttribute('data-command', 'actions');
	rerender(<AgentPanelHost context={managedContext()} projectId='two' />);
	expect(screen.queryByTestId('agent-panel')).toBeNull();
});
