// SPDX-License-Identifier: AGPL-3.0-or-later
import { act, fireEvent, render, screen } from '@testing-library/react';
import RinspaceWritingFocus from '@extras/workspace/rinspace/RinspaceWritingFocus';

let mockPath = '/main.md';
const mockNavigate = jest.fn();
jest.mock('@src/hooks/useEditorTabs', () => ({
  useEditorTabs: () => ({ getActiveTab: () => ({ title: mockPath.split('/').at(-1), filePath: mockPath }) }),
}));
jest.mock('@src/services/LinkNavigationService', () => ({
  linkNavigationService: { navigate: (link: unknown) => mockNavigate(link) },
}));
jest.mock('@src/i18n', () => ({ t: (key: string) => key }));

const root = document.documentElement;
const media = Object.assign(new EventTarget(), { matches: true });
const prior = window.matchMedia;
beforeEach(() => {
  mockPath = '/main.md';
  mockNavigate.mockReset();
  media.matches = true;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => media });
});
afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: prior });
});

const button = (name: string) => screen.getByRole('button', { name });

test('only Markdown chapters go to the catalog, other files open the mobile explorer', () => {
  const explorer = jest.fn();
  document.addEventListener('texlyre-mobile-view-request', explorer);
  try {
    mockPath = '/chapters/abc.md';
    const { rerender } = render(<RinspaceWritingFocus projectId="sample" markdown book title="Geometry" />);
    fireEvent.click(button('Book chapters'));
    expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ value: '/main.md' }));
    fireEvent.click(button('More'));
    mockPath = '/main.md';
    rerender(<RinspaceWritingFocus projectId="sample" markdown book title="Geometry" />);
    expect(root.dataset.rinTools).toBeUndefined();
    fireEvent.click(button('Geometry'));
    mockPath = '/chapters/abc.tex';
    rerender(<RinspaceWritingFocus projectId="sample" markdown={false} book={false} />);
    fireEvent.click(button('abc.tex'));
    expect(explorer).toHaveBeenCalledTimes(2);
    expect(explorer).toHaveBeenLastCalledWith(expect.objectContaining({ detail: { view: 'explorer' } }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  } finally {
    document.removeEventListener('texlyre-mobile-view-request', explorer);
  }
});

test('switches tool groups and clears the group on Escape, view changes and unmount', () => {
  const { unmount } = render(<RinspaceWritingFocus projectId="sample" markdown={false} book={false} />);
  expect(root.dataset.rinTools).toBeUndefined();
  fireEvent.click(button('More'));
  expect(root.dataset.rinTools).toBe('edit');
  fireEvent.click(button('Files'));
  expect(root.dataset.rinTools).toBe('files');
  fireEvent.click(button('Settings'));
  expect(root.dataset.rinTools).toBe('settings');
  expect(button('Settings')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(root.dataset.rinTools).toBeUndefined();
  expect(button('More')).toHaveFocus();
  fireEvent.click(button('More'));
  fireEvent(document, new CustomEvent('texlyre-mobile-view-request', { detail: { view: 'output' } }));
  expect(root.dataset.rinTools).toBeUndefined();
  fireEvent.click(button('More'));
  unmount();
  expect(root.dataset.rinTools).toBeUndefined();
});

test('typing closes the tools and view resizing restores controls without affecting dialogs', () => {
  const { container, unmount } = render(<>
    <RinspaceWritingFocus projectId="sample" markdown={false} book={false} />
    <div className="milkdown-visual-pane">
      <div className="ProseMirror" contentEditable tabIndex={0} />
      <div data-role="modal"><div className="ProseMirror" contentEditable tabIndex={0} /></div>
    </div>
  </>);
  const [page, modal] = Array.from(container.querySelectorAll<HTMLElement>('.ProseMirror'));
  for (const node of [page, modal]) Object.defineProperty(node, 'isContentEditable', { value: true });
  act(() => modal.focus());
  expect(root.dataset.rinWriting).toBeUndefined();
  fireEvent.click(button('More'));
  act(() => page.focus());
  expect(root.dataset.rinTools).toBeUndefined();
  expect(page).toHaveAttribute('data-rin-input');
  expect(root.dataset.rinWriting).toBe('true');
  fireEvent.click(button('Done'));
  expect(root.dataset.rinWriting).toBeUndefined();
  expect(page).not.toHaveAttribute('data-rin-input');
  act(() => page.focus());
  act(() => {
    media.matches = false;
    media.dispatchEvent(new Event('change'));
  });
  expect(root.dataset.rinWriting).toBeUndefined();
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  unmount();
  expect(root.style.getPropertyValue('--rin-writing-height')).toBe('');
});

test('inline math follows the visible keyboard area without adding a second toolbar', () => {
  const priorViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const viewport = Object.assign(new EventTarget(), { height: 326, offsetTop: 0 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  const { unmount } = render(<>
    <RinspaceWritingFocus projectId="sample" markdown book />
    <div data-role="modal"><form className="rin-inline-form"><input /></form></div>
  </>);
  try {
    act(() => screen.getByRole('textbox').focus());
    expect(root.style.getPropertyValue('--rin-writing-height')).toBe('326px');
    expect(root).not.toHaveAttribute('data-rin-writing');
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    viewport.height = 181;
    viewport.offsetTop = 26;
    act(() => { viewport.dispatchEvent(new Event('resize')); });
    expect(root.style.getPropertyValue('--rin-writing-height')).toBe('181px');
    expect(root.style.getPropertyValue('--rin-writing-top')).toBe('26px');
    expect(root).toHaveAttribute('data-rin-short-viewport');
  } finally {
    unmount();
    if (priorViewport) Object.defineProperty(window, 'visualViewport', priorViewport);
    else Reflect.deleteProperty(window, 'visualViewport');
  }
  expect(root).not.toHaveAttribute('data-rin-short-viewport');
  expect(root.style.getPropertyValue('--rin-writing-height')).toBe('');
});

test('keyboard resize reveals the caret inside the paper without moving a text selection', () => {
  jest.useFakeTimers();
  const { container, unmount } = render(<>
    <RinspaceWritingFocus projectId="sample" markdown={false} book={false} />
    <div className="milkdown-visual-pane">
      <div className="milkdown-editor-host"><div className="ProseMirror" contentEditable tabIndex={0} /></div>
    </div>
  </>);
  const editor = container.querySelector<HTMLElement>('.ProseMirror')!;
  const scroll = editor.parentElement!;
  Object.defineProperty(editor, 'isContentEditable', { value: true });
  Object.defineProperty(scroll, 'clientHeight', { value: 280 });
  scroll.getBoundingClientRect = () => ({ top: 0, bottom: 280 } as DOMRect);
  const selection = {
    isCollapsed: true, rangeCount: 1, anchorNode: editor,
    getRangeAt: () => ({ getBoundingClientRect: () => ({ top: 531, bottom: 550, height: 19 }) }),
  };
  const getSelection = jest.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection);
  const resize = () => act(() => {
    window.dispatchEvent(new Event('resize'));
    jest.advanceTimersByTime(40);
  });
  try {
    act(() => editor.focus());
    resize();
    expect(scroll.scrollTop).toBe(294);
    selection.isCollapsed = false;
    resize();
    expect(scroll.scrollTop).toBe(294);
  } finally {
    unmount();
    getSelection.mockRestore();
    jest.useRealTimers();
  }
});

test('returning from a compiler project cannot strand Markdown on the empty output view', () => {
  const request = jest.fn();
  document.body.classList.add('mobile-view-output');
  document.addEventListener('texlyre-mobile-view-request', request);
  try {
    const { rerender, unmount } = render(<RinspaceWritingFocus projectId="a" markdown={false} book={false} />);
    expect(request).not.toHaveBeenCalled();
    rerender(<RinspaceWritingFocus projectId="b" markdown book />);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ detail: { view: 'editor' } }));
    expect(root.dataset.rinMarkdown).toBe('true');
    unmount();
    expect(root.dataset.rinMarkdown).toBeUndefined();
  } finally {
    document.removeEventListener('texlyre-mobile-view-request', request);
    document.body.classList.remove('mobile-view-output');
  }
});
