// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import WorkspaceProjectList from '@/components/project/WorkspaceProjectList';
import RinspaceProjectEdit from '@extras/workspace/rinspace/RinspaceProjectEdit';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';
import { searchBindableTags, updateProject } from '@extras/workspace/rinspace/RinspaceProjectCreation';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn() }));
jest.mock('@extras/workspace/rinspace/RinspaceProjectCreation', () => ({
	searchBindableTags: jest.fn(async () => []),
	updateProject: jest.fn(async () => ({ repositoryId: '41' })),
}));
jest.mock('@extras/workspace/rinspace/RinspaceCoverField', () => ({
	__esModule: true,
	default: ({ onChange }: { onChange(value: string): void }) => <button type='button' onClick={() => onChange('/cover/new.jpg')}>Fixture cover</button>,
}));

const session = loadRinspaceSession as jest.MockedFunction<typeof loadRinspaceSession>;
const update = updateProject as jest.MockedFunction<typeof updateProject>;
const project: WorkspaceCatalogProject = {
	id: '41', name: 'Managed article', description: 'Summary', repositoryLabel: 'a/41',
	contentType: 'article', defaultRef: 'main', private: true, access: 'owner',
	openIntent: { mode: 'managed', owner: 'a', repository: '41', ref: 'main' },
	management: {
		contentId: '9', slug: 'managed-article', excerpt: 'Summary', coverUrl: '', sourceFormat: 'latex',
		sourceVisibility: 'private', publicationStatus: 'draft', tags: [{ id: '7', displayName: 'Algebra' }],
	},
};

beforeEach(() => {
	session.mockResolvedValue({ status: 'authenticated', csrfToken: 'proof', user: { id: 'alice', sessionEpoch: 1, identityVersion: 1 }, currentSession: { sid: 'sid', version: 1 } });
	jest.clearAllMocks();
});

it('shows the full excerpt on hover and omits the empty description in both views', () => {
	localStorage.removeItem('texlyre-workspace-project-view');
	const empty = { ...project, id: '42', name: 'Other article', repositoryLabel: 'a/42', description: '' };
	const { container } = render(<WorkspaceProjectList projects={[project, empty]} onOpenProject={async () => {}} />);
	for (const view of ['projects-grid', 'ui-list']) {
		expect(container.querySelector('[data-role="workspace-projects"]')).toHaveClass(view);
		expect(screen.getByText('Summary')).toHaveAttribute('title', 'Summary');
		expect(container.querySelectorAll('.project-card-description')).toHaveLength(1);
		expect(screen.getAllByText('a/42')).toHaveLength(1);
		if (view === 'projects-grid') fireEvent.click(screen.getByTitle('List View'));
	}
	localStorage.removeItem('texlyre-workspace-project-view');
});

it('shows owner-only native card management actions', () => {
	const edit = jest.fn();
	const remove = jest.fn();
	render(<WorkspaceProjectList projects={[project, { ...project, id: '42', access: 'collaborator', management: undefined }]} onOpenProject={async () => {}} onEditProject={edit} onDeleteProject={remove} />);
	const editButton = screen.getByTitle('Edit Project');
	const deleteButton = screen.getByTitle('Delete Project');
	expect(editButton).toHaveClass('button');
	expect(editButton).not.toHaveClass('secondary');
	expect(deleteButton).toHaveClass('button', 'danger');
	expect(deleteButton).not.toHaveClass('secondary');
	expect(editButton).not.toHaveTextContent('Edit');
	expect(deleteButton).not.toHaveTextContent('Delete');
	fireEvent.click(editButton);
	expect(edit).toHaveBeenCalledWith(project);
	fireEvent.click(deleteButton);
	expect(remove).toHaveBeenCalledWith(project);
});

it('keeps type and format fixed while saving editable metadata', async () => {
	const saved = jest.fn();
	render(<RinspaceProjectEdit project={project} onClose={() => {}} onSaved={saved} />);
	await waitFor(() => expect(session).toHaveBeenCalled());
	expect(screen.getByText((_content, element) => element?.textContent === 'Article · LaTeX')).toBeInTheDocument();
	fireEvent.change(screen.getByLabelText('Project Name'), { target: { value: 'Renamed article' } });
	fireEvent.change(screen.getByLabelText('Source visibility'), { target: { value: 'open' } });
	fireEvent.change(screen.getByLabelText('Publication status'), { target: { value: 'published' } });
	fireEvent.click(screen.getByRole('button', { name: 'Fixture cover' }));
	fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({
		title: 'Renamed article', sourceVisibility: 'open', publicationStatus: 'published', coverRef: '/cover/new.jpg', tagIds: ['7'],
	}), expect.any(AbortSignal), 'alice'));
	expect(saved).toHaveBeenCalled();
});

it('shows the repository number as a hint and requires a real title for publication', async () => {
	const untitled = { ...project, name: '9', management: { ...project.management!, untitled: true, tags: [] } };
	render(<RinspaceProjectEdit project={untitled} publishSource onClose={() => {}} onSaved={jest.fn()} />);
	const name = screen.getByLabelText('Project Name');
	expect(name).toHaveAttribute('placeholder', '9');
	expect(name).toHaveValue('');
	const draft = screen.getByRole('button', { name: 'Save Draft' });
	await waitFor(() => expect(draft).toBeEnabled());
	fireEvent.change(screen.getByLabelText('Publication status'), { target: { value: 'published' } });
	const publish = screen.getByRole('button', { name: 'Publish' });
	expect(publish).toBeDisabled();
	fireEvent.change(name, { target: { value: '第一篇文章' } });
	expect(publish).toBeEnabled();
	fireEvent.click(publish);
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({ title: '第一篇文章', tagIds: [] }), expect.anything(), 'alice'));
});

it('publishes only the chosen canonical tag IDs after changing the existing selection', async () => {
	const id = '9007199254740993';
	jest.mocked(searchBindableTags).mockResolvedValueOnce([
		{ id, displayName: 'Geometry', usageScope: 'Geometric proofs', parentTagIds: ['3'] },
	]);
	render(<RinspaceProjectEdit project={project} publishSource onClose={() => {}} onSaved={jest.fn()} />);
	fireEvent.click(screen.getByRole('button', { name: 'Remove Algebra' }));
	fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Geometry' } });
	fireEvent.click(await screen.findByRole('button', { name: /Geometry.*Add/ }));
	expect(searchBindableTags).toHaveBeenCalledWith('Geometry', expect.any(AbortSignal), 'alice');
	fireEvent.change(screen.getByLabelText('Publication status'), { target: { value: 'published' } });
	fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({
		publicationStatus: 'published', tagIds: [id],
	}), expect.any(AbortSignal), 'alice'));
});
