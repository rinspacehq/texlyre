// SPDX-License-Identifier: AGPL-3.0-or-later
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import WorkspaceProjectList from '@/components/project/WorkspaceProjectList';
import RinspaceProjectEdit from '@extras/workspace/rinspace/RinspaceProjectEdit';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';
import {
	createTag, projectCreationCapability, retryTagOperation, RinspaceRequestError,
	searchBindableTags, tagCandidates, tagOperation, type TagCreationOperation, updateProject,
} from '@extras/workspace/rinspace/RinspaceProjectCreation';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn() }));
jest.mock('@extras/workspace/rinspace/RinspaceProjectCreation', () => ({
	searchBindableTags: jest.fn(async () => []),
	projectCreationCapability: jest.fn(),
	tagCandidates: jest.fn(async () => []),
	createTag: jest.fn(async () => ({ operationId: 'op', state: 'pending', tagId: 999 })),
	tagOperation: jest.fn(async () => ({ operationId: 'op', state: 'active', tagId: 17 })),
	retryTagOperation: jest.fn(async () => ({ operationId: 'op', state: 'pending' })),
	RinspaceRequestError: jest.requireActual('@extras/workspace/rinspace/RinspaceProjectCreation').RinspaceRequestError,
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

const capability = {
	schemaVersion: 'rinspace-editor-project-creation/v1', enabled: true, kinds: ['article'], sourceFormats: ['latex'],
	maxTags: 6, defaultVisibility: 'private', tagCreationEnabled: true,
} satisfies Awaited<ReturnType<typeof projectCreationCapability>>;

beforeEach(() => {
	jest.mocked(projectCreationCapability).mockResolvedValue(capability);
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
	fireEvent.click(screen.getByRole('radio', { name: 'Public' }));
	fireEvent.click(screen.getByRole('radio', { name: 'Published' }));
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
	const name = screen.getByLabelText('Title');
	expect(name).toHaveAttribute('placeholder', '9');
	expect(name).toHaveValue('');
	const draft = screen.getByRole('button', { name: 'Save Draft' });
	await waitFor(() => expect(draft).toBeEnabled());
	fireEvent.click(screen.getByRole('radio', { name: 'Published' }));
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
	fireEvent.click(screen.getByRole('radio', { name: 'Published' }));
	fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({
		publicationStatus: 'published', tagIds: [id],
	}), expect.any(AbortSignal), 'alice'));
});

const button = (name: string) => screen.getByRole('button', { name });
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function beginTag() {
	render(<RinspaceProjectEdit project={project} publishSource onClose={jest.fn()} onSaved={jest.fn()} />);
	fill('Title', 'Edited manuscript');
	fireEvent.click(button('Fixture cover'));
	fireEvent.click(screen.getByRole('radio', { name: 'Public' }));
	fireEvent.click(screen.getByRole('radio', { name: 'Published' }));
	fill('Tags', 'New math');
	fireEvent.click(await screen.findByRole('button', { name: 'Create “New math”' }));
	expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
	expect(button('Create and add')).toBeDisabled();
	fill('Usage scope', '  Proofs and questions  ');
}

it('creates a tag with an existing parent, waits for activation and restores the edited publication', async () => {
	let resolve!: (op: TagCreationOperation) => void;
	jest.mocked(tagOperation).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
	await beginTag();
	expect(projectCreationCapability).toHaveBeenCalledWith(expect.any(AbortSignal), 'alice');
	await waitFor(() => expect(tagCandidates).toHaveBeenCalledWith('New math', expect.any(AbortSignal), 'alice'));
	jest.mocked(searchBindableTags).mockResolvedValueOnce([
		{ id: '22', displayName: 'Mathematics', usageScope: 'Math topics', parentTagIds: [] },
	]);
	fill('Parent tags (optional)', 'Math');
	const parent = await screen.findByRole('button', { name: /Mathematics.*Add/ });
	expect(screen.queryByRole('button', { name: 'Create “Math”' })).toBeNull();
	fireEvent.click(parent);
	const create = button('Create and add');
	fireEvent.click(create);
	fireEvent.click(create);
	await screen.findByText('Tag creation is pending. It will be added when active.');
	expect(createTag).toHaveBeenCalledTimes(1);
	expect(createTag).toHaveBeenCalledWith({
		displayName: 'New math', usageScope: 'Proofs and questions', parentTagIds: [22],
		idempotencyKey: expect.stringMatching(/^editor-tag-/),
	}, expect.any(AbortSignal), 'alice');
	expect(update).not.toHaveBeenCalled();
	expect(tagOperation).toHaveBeenCalledWith('op', expect.any(AbortSignal), 'alice');
	await act(async () => resolve({ operationId: 'op', state: 'active', tagId: 17 }));
	expect(button('Remove New math')).toBeVisible();
	fireEvent.click(button('Publish'));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({
		title: 'Edited manuscript', coverRef: '/cover/new.jpg', sourceVisibility: 'open',
		publicationStatus: 'published', tagIds: ['7', '17'],
	}), expect.any(AbortSignal), 'alice'));
});

it('keeps selections on cancellation, blocks unavailable creation and never binds free text', async () => {
	jest.mocked(projectCreationCapability).mockResolvedValue({ ...capability, tagCreationEnabled: false });
	await beginTag();
	await screen.findByText('Tag creation unavailable');
	expect(tagCandidates).not.toHaveBeenCalled();
	fireEvent.click(button('Back to tags'));
	expect(screen.getByLabelText('Title')).toHaveValue('Edited manuscript');
	expect(screen.getByLabelText('Tags')).toHaveValue('New math');
	fireEvent.click(button('Publish'));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({ tagIds: ['7'] }), expect.anything(), 'alice'));
	expect(createTag).not.toHaveBeenCalled();
});

it('rechecks a concurrent name conflict and selects only the verified existing tag', async () => {
	jest.mocked(createTag).mockRejectedValueOnce(new RinspaceRequestError(409, 'tag_name_context_conflict', 'duplicate'));
	jest.mocked(tagCandidates).mockResolvedValueOnce([]).mockResolvedValueOnce([
		{ id: 27, displayName: 'New math', usageScope: 'Existing scope', parentTagIds: [] },
	]);
	await beginTag();
	await waitFor(() => expect(button('Create and add')).toBeEnabled());
	fireEvent.click(button('Create and add'));
	const match = await screen.findByRole('button', { name: /New math.*Existing scope.*Add/ });
	expect(button('Create and add')).toBeDisabled();
	jest.mocked(searchBindableTags).mockResolvedValueOnce([
		{ id: '27', displayName: 'New math', usageScope: 'Existing scope', parentTagIds: [] },
	]);
	fireEvent.click(match);
	await screen.findByRole('button', { name: 'Remove New math' });
	expect(createTag).toHaveBeenCalledTimes(1);
	expect(tagOperation).not.toHaveBeenCalled();
	fireEvent.click(button('Publish'));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({ tagIds: ['7', '27'] }), expect.anything(), 'alice'));
});

it('reuses the original request key on network failure and retries accepted operations by ID', async () => {
	jest.mocked(createTag).mockRejectedValueOnce(new Error('response lost'));
	jest.mocked(tagOperation).mockResolvedValueOnce({ operationId: 'op', state: 'failed', retryable: true });
	await beginTag();
	await waitFor(() => expect(button('Create and add')).toBeEnabled());
	fireEvent.click(button('Create and add'));
	await screen.findByText('Tag creation unavailable');
	fireEvent.click(button('Create and add'));
	fireEvent.click(await screen.findByRole('button', { name: 'Retry Tag creation' }));
	await screen.findByRole('button', { name: 'Remove New math' });
	const calls = jest.mocked(createTag).mock.calls;
	expect(calls).toHaveLength(2);
	expect(calls[0][0].idempotencyKey).toBe(calls[1][0].idempotencyKey);
	expect(retryTagOperation).toHaveBeenCalledWith('op', expect.any(AbortSignal), 'alice');
	expect(update).not.toHaveBeenCalled();
});

it('ignores a late activation after leaving the tag form', async () => {
	let resolve!: (op: TagCreationOperation) => void;
	jest.mocked(tagOperation).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
	await beginTag();
	await waitFor(() => expect(button('Create and add')).toBeEnabled());
	fireEvent.click(button('Create and add'));
	await waitFor(() => expect(tagOperation).toHaveBeenCalled());
	fireEvent.click(button('Back to tags'));
	await act(async () => resolve({ operationId: 'op', state: 'active', tagId: 17 }));
	expect(screen.queryByRole('button', { name: 'Remove New math' })).toBeNull();
	expect(button('Remove Algebra')).toBeVisible();
});

it('preserves scope when the candidate check fails and will not create until it succeeds', async () => {
	jest.mocked(tagCandidates).mockRejectedValueOnce(new Error('unavailable'));
	await beginTag();
	fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
	await waitFor(() => expect(button('Create and add')).toBeEnabled());
	expect(screen.getByLabelText('Usage scope')).toHaveValue('  Proofs and questions  ');
	expect(createTag).not.toHaveBeenCalled();
	expect(tagCandidates).toHaveBeenCalledTimes(2);
});

it.each([
	['Save Draft', 'draft'],
	['Publish', 'published'],
])('applies the app draft action %s directly, preserving the chosen visibility', async (action, status) => {
	const saved = jest.fn();
	const prepare = jest.fn(async () => ({}));
	render(<RinspaceProjectEdit project={project} appWriter publishSource
		beforeSave={prepare} onClose={jest.fn()} onSaved={saved} />);
	await waitFor(() => expect(button(action)).toBeEnabled());
	expect(screen.queryByRole('radio', { name: 'Published' })).toBeNull();
	fireEvent.click(screen.getByRole('radio', { name: 'Public' }));
	fill('Title', 'A new title');
	fireEvent.click(button(action));
	await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
	const intent = expect.objectContaining({ title: 'A new title', publicationStatus: status, sourceVisibility: 'open' });
	expect(prepare).toHaveBeenCalledWith(intent, expect.any(AbortSignal));
	expect(update).toHaveBeenCalledWith('41', intent, expect.any(AbortSignal), 'alice');
	expect(saved.mock.calls[0][1].management.publicationStatus).toBe(status);
});

it('allows an untitled app draft to be saved but never published', async () => {
	const draft = { ...project, management: { ...project.management!, untitled: true } };
	render(<RinspaceProjectEdit project={draft} appWriter publishSource onClose={jest.fn()} onSaved={jest.fn()} />);
	await waitFor(() => expect(button('Save Draft')).toBeEnabled());
	fill('Title', '  ');
	expect(button('Publish')).toBeDisabled();
	fireEvent.click(button('Publish'));
	expect(update).not.toHaveBeenCalled();
	fireEvent.click(button('Save Draft'));
	await waitFor(() => expect(update).toHaveBeenCalledWith('41', expect.objectContaining({
		title: '', publicationStatus: 'draft',
	}), expect.any(AbortSignal), 'alice'));
});

it('requires a status change before returning an already published app work to draft', async () => {
	const published = { ...project, management: { ...project.management!, publicationStatus: 'published' as const } };
	render(<RinspaceProjectEdit project={published} appWriter publishSource onClose={jest.fn()} onSaved={jest.fn()} />);
	await waitFor(() => expect(button('Publish')).toBeEnabled());
	expect(screen.queryByRole('button', { name: 'Save Draft' })).toBeNull();
	fireEvent.click(screen.getByRole('radio', { name: 'Draft' }));
	expect(button('Save Draft')).toBeEnabled();
	expect(update).not.toHaveBeenCalled();
});
