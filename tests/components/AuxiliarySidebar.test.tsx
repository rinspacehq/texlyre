import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import AuxiliaryPanelPortal from '@src/components/auxiliary/AuxiliaryPanelPortal';
import AuxiliarySidebarHost from '@src/components/auxiliary/AuxiliarySidebarHost';
import AuxiliaryPanelToggle from '@src/components/auxiliary/AuxiliaryPanelToggle';
import { AuxiliarySidebarProvider } from '@src/contexts/AuxiliarySidebarContext';

const AgentIcon = () => <svg aria-hidden='true' />;
const CommentIcon = () => <svg aria-hidden='true' />;

let agentInstances = 0;

const StatefulAgent = () => {
	const [instance] = useState(() => ++agentInstances);
	return <div data-testid='agent-content' data-instance={instance}>agent</div>;
};

const Fixture = () => {
	const [agentOpen, setAgentOpen] = useState(true);
	const [commentsOpen, setCommentsOpen] = useState(false);

	return (
		<AuxiliarySidebarProvider>
			<div role='toolbar' data-auxiliary-toolbar>
				<AuxiliaryPanelToggle panelId='agent' />
				<AuxiliaryPanelToggle panelId='comments' />
			</div>
			<button type='button' onClick={() => setCommentsOpen(true)}>
				open comments externally
			</button>
			<AuxiliaryPanelPortal
				id='agent'
				label='琳'
				icon={AgentIcon}
				order={10}
				open={agentOpen}
				onOpenChange={setAgentOpen}
			>
				<StatefulAgent />
			</AuxiliaryPanelPortal>
			<AuxiliaryPanelPortal
				id='comments'
				label='评论'
				icon={CommentIcon}
				order={20}
				open={commentsOpen}
				onOpenChange={setCommentsOpen}
			>
				<div data-testid='comments-content'>comments</div>
			</AuxiliaryPanelPortal>
			<AuxiliarySidebarHost width={360} onResize={() => undefined} />
		</AuxiliarySidebarProvider>
	);
};

beforeEach(() => {
	agentInstances = 0;
});

test('opens tools from the toolbar and keeps the Agent mounted across tool switches', async () => {
	render(<Fixture />);

	const agentTab = await screen.findByRole('button', { name: '琳' });
	const commentsTab = screen.getByRole('button', { name: '评论' });
	await waitFor(() => expect(agentTab).toHaveAttribute('aria-expanded', 'true'));
	const instance = screen.getByTestId('agent-content').dataset.instance;

	fireEvent.click(commentsTab);
	await waitFor(() =>
		expect(commentsTab).toHaveAttribute('aria-expanded', 'true'),
	);
	expect(screen.getByTestId('comments-content')).toBeInTheDocument();

	fireEvent.click(agentTab);
	await waitFor(() => expect(agentTab).toHaveAttribute('aria-expanded', 'true'));
	expect(screen.getByTestId('agent-content').dataset.instance).toBe(instance);
});

test('collapses content and lets the toolbar reopen it without duplicate entries', async () => {
	render(<Fixture />);

	const agentTab = await screen.findByRole('button', { name: '琳' });
	await waitFor(() => expect(agentTab).toHaveAttribute('aria-expanded', 'true'));
	fireEvent.click(agentTab);

	await waitFor(() => expect(agentTab).toHaveAttribute('aria-expanded', 'false'));
	expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
	expect(screen.getAllByRole('button', { name: '琳' })).toHaveLength(1);
	fireEvent.click(agentTab);
	await waitFor(() => expect(agentTab).toHaveAttribute('aria-expanded', 'true'));
	expect(screen.getByRole('button', { name: '评论' })).toBeInTheDocument();
});

test('selects a panel when an existing external control opens it', async () => {
	render(<Fixture />);

	const commentsTab = await screen.findByRole('button', { name: '评论' });
	fireEvent.click(
		screen.getByRole('button', { name: 'open comments externally' }),
	);

	await waitFor(() =>
		expect(commentsTab).toHaveAttribute('aria-expanded', 'true'),
	);
	expect(screen.getByRole('button', { name: '琳' })).toHaveAttribute(
		'aria-expanded',
		'false',
	);
});


test('anchors the overlay below the toolbar so tool buttons remain reachable', async () => {
	const measure = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
		return { bottom: this.hasAttribute('data-auxiliary-toolbar') ? 92 : 0 } as DOMRect;
	});
	try {
		render(<Fixture />);
		await waitFor(() => expect(document.querySelector('.auxiliary-sidebar')).toHaveStyle('--auxiliary-toolbar-bottom: 92px'));
	} finally { measure.mockRestore(); }
});
