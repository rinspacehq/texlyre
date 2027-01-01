// SPDX-License-Identifier: AGPL-3.0-or-later
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import RinspaceTagPicker from '@extras/workspace/rinspace/RinspaceTagPicker';
import { type BindableTag, searchBindableTags } from '@extras/workspace/rinspace/RinspaceProjectCreation';

jest.mock('@extras/workspace/rinspace/RinspaceProjectCreation', () => ({ searchBindableTags: jest.fn() }));
const search = jest.mocked(searchBindableTags);
const tag = (id: string, displayName: string): BindableTag => ({ id, displayName, usageScope: displayName, parentTagIds: [] });
function Fixture({ initial = [] }: {initial?: BindableTag[]}) {
	const [value, set] = useState(initial);
	return <RinspaceTagPicker actorId='author' disabled={false} value={value} onChange={set} onCreate={jest.fn()} />;
}
const type = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
beforeEach(() => { search.mockReset(); });

it('puts exact matches first, removes duplicate descriptions and clears old results on selection', async () => {
	search.mockResolvedValue([tag('2', '代数学'), tag('1', '数学')]);
	render(<Fixture />);
	type('数');
	expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 characters.');
	expect(search).not.toHaveBeenCalled();
	type('数学');
	expect(screen.getByRole('status')).toHaveTextContent('Searching...');
	const buttons = await screen.findAllByRole('button');
	expect(buttons[0]).toHaveTextContent(/^数学Add$/);
	fireEvent.click(buttons[0]);
	expect(screen.getByRole('searchbox')).toHaveValue('');
	expect(screen.queryByText('代数学')).toBeNull();
	expect(screen.getByText(/1 \/ 6/)).toBeVisible();
	fireEvent.click(screen.getByRole('button', {name: 'Remove 数学'}));
	expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('ignores stale responses even when transport ignores cancellation', async () => {
	let resolve!: (tags: BindableTag[]) => void;
	search.mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValueOnce([]);
	render(<Fixture />);
	type('数学');
	await waitFor(() => expect(search).toHaveBeenCalled());
	type('文学');
	await screen.findByRole('button', { name: 'Create “文学”' });
	await act(async () => resolve([tag('1', '数学')]));
	expect(screen.queryByText('数学')).toBeNull();
	expect(screen.getByRole('button', { name: 'Create “文学”' })).toBeVisible();
});

it('keeps matching selected tags removable at the six tag limit', async () => {
	const initial = Array.from({length: 6}, (_,i) => tag(String(i + 1), 'Topic ' + i));
	search.mockResolvedValue([initial[0], tag('7','Topic 7')]);
	render(<Fixture initial={initial}/>);
	type('Topic');
	const add = await screen.findByRole('button', {name: 'Topic 7 Add'});
	expect(add).toBeDisabled();
	fireEvent.click(screen.getByRole('button', {pressed: true}));
	expect(add).toBeEnabled();
	fireEvent.keyDown(screen.getByRole('searchbox'), {key:'Enter', isComposing:true});
	expect(screen.getByText(/5 \/ 6/)).toBeVisible();
	fireEvent.click(add);
	expect(screen.getByText(/6 \/ 6/)).toBeVisible();
});

it('reports a failed search without disabling the form and supports Enter', async () => {
	search.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([tag('1','Novel')]);
	render(<Fixture />);
	type('Nov');
	await screen.findByText('Tag search unavailable');
	type('Novel');
	await screen.findByText('Add');
	fireEvent.keyDown(screen.getByRole('searchbox'), {key:'Enter'});
	expect(screen.getByRole('button', {name:'Remove Novel'})).toBeVisible();
});

it('does not silently add a different tag when Enter matches an existing selection', async () => {
	const selected = tag('1', '数学');
	search.mockResolvedValue([selected, tag('2', '代数学')]);
	render(<Fixture initial={[selected]} />);
	type('数学');
	await screen.findByText('Add');
	fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
	expect(screen.getByText(/1 \/ 6/)).toBeVisible();
	expect(screen.getByRole('searchbox')).toHaveValue('数学');
});

it('requires an explicit choice for ambiguous names, fuzzy suggestions and IME input', async () => {
	search.mockResolvedValueOnce([tag('2', '几何'), tag('3', '几何')]).mockResolvedValueOnce([tag('1', '代数几何')]);
	render(<Fixture />);
	type('几何');
	await screen.findAllByText('Add');
	const input = screen.getByRole('searchbox');
	fireEvent.keyDown(input, { key: 'Enter' });
	expect(screen.getByText('0 / 6')).toBeVisible();
	expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
	type('代数');
	await screen.findByRole('button', { name: 'Create “代数”' });
	fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
	fireEvent.keyDown(input, { key: 'Enter' });
	expect(screen.getByText('0 / 6')).toBeVisible();
	fireEvent.keyDown(input, { key: 'Escape' });
	expect(input).toHaveValue('');
});
