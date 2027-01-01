// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import type { EditorView } from '@milkdown/kit/prose/view';
import { AppInlineMath } from '@extras/viewers/milkdown/toolbar/AppInlineMath';

jest.mock('@src/i18n', () => ({ t: (key: string) => key }));
jest.mock('@extras/viewers/milkdown/toolbar/AppFormulaPreview', () => ({ AppFormulaPreview: () => null }));

function mount() {
	const doc = { textBetween: () => '', nodeAt: () => ({ attrs: { value: 'x' } }), eq: jest.fn(() => true) };
	const view = {
		state: { doc, selection: { from: 2, to: 2, eq: () => true } },
		editable: true, focus: jest.fn(), dispatch: jest.fn(),
	};
	const close = jest.fn();
	render(<AppInlineMath view={view as unknown as EditorView} at={2} onClose={close} />);
	return { view, doc, close, input: screen.getByRole('textbox') };
}

test('cancelling or clearing a formula never inserts an empty math atom', () => {
	const { view, close, input } = mount();
	expect(input).toHaveValue('x');
	fireEvent.change(input, { target: { value: '  ' } });
	expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
	fireEvent.keyDown(document, { key: 'Escape' });
	expect(view.dispatch).not.toHaveBeenCalled();
	expect(close).toHaveBeenCalled();
	expect(view.focus).toHaveBeenCalled();
});

test('rejects a stale position if another edit changed the document under the math panel', () => {
	const { view, doc, close, input } = mount();
	fireEvent.change(input, { target: { value: 'y' } });
	doc.eq.mockReturnValue(false);
	fireEvent.click(screen.getByRole('button', { name: 'Done' }));
	expect(screen.getByRole('alert')).toBeInTheDocument();
	expect(input).toHaveValue('y');
	expect(view.dispatch).not.toHaveBeenCalled();
	expect(close).not.toHaveBeenCalled();
});
