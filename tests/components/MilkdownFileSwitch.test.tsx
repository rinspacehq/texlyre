// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import MilkdownViewer from '@extras/viewers/milkdown/MilkdownViewer';
import { editorDraftService } from '@src/services/EditorDraftService';

// Keep buffers in the browser realm; Node's TextEncoder returns foreign buffers in jsdom.
const browserBytes = (text: string): ArrayBuffer => new Uint8Array(new TextEncoder().encode(text)).buffer as ArrayBuffer;

const mockMounts: Array<{ fileId: string; markdown: string }> = [];
const mockHeadingRule = jest.fn((_mode: string) => () => async () => () => {});
let mockHostCoordinate: string | undefined;
const mockReadBook = jest.fn((): Promise<{ catalog: { chapters: { path: string }[] } }> => Promise.reject(new Error('not a book')));
// This package exposes ESM imports; the CJS host suite verifies its wiring here.
// Actual input transactions are exercised in the browser with the release package.
jest.mock('@rinspacehq/markdown-writer', () => ({ createHeadingInputRule: (mode: string) => mockHeadingRule(mode) }), { virtual: true });
const mockSettings = { getSetting: () => ({ value: false }) };
const mockProperties = { getProperty: () => 'text', setProperty: jest.fn(), registerProperty: jest.fn() };
jest.mock('@src/hooks/useSettings', () => ({ useSettings: () => mockSettings }));
jest.mock('@src/hooks/useProperties', () => ({ useProperties: () => mockProperties }));
jest.mock('@src/hooks/usePluginFileInfo', () => ({ usePluginFileInfo: (id: string, name: string) => ({ filePath: '/' + name, fileName: name, fileSize: 1 }) }));
jest.mock('@src/plugins/PluginRegistry', () => ({ pluginRegistry: { getWorkspaceExtensions: () => mockHostCoordinate ? {
	host: { getCurrentContext: () => ({ mode: 'managed', binding: { workspaceId: 'switch-project', repositoryFullName: mockHostCoordinate } }) },
} : {} } }));
jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'switch-project', updateFileContent: jest.fn(async () => ({})) } }));
jest.mock('@src/services/HostFileEditorService', () => ({ hostFileEditorService: { registerAdapter: () => () => {} } }));
jest.mock('@extras/viewers/milkdown/imageResolver', () => ({ createImageResolver: () => ({ dispose: () => {} }) }));
jest.mock('@extras/viewers/milkdown/toolbar/pasteUpload', () => ({ createMilkdownPasteHandler: () => undefined }));
jest.mock('@extras/viewers/milkdown/settings', () => ({ getEnabledMilkdownPluginIds: () => new Set() }));
jest.mock('@extras/viewers/milkdown/MilkdownViewerPlugin', () => ({ PLUGIN_NAME: 'Markdown', PLUGIN_VERSION: 'test' }));
jest.mock('@extras/viewers/milkdown/milkdownSetup', () => ({ readMarkdown: jest.fn(), applyMarkdownHostEdits: jest.fn() }));
jest.mock('@extras/viewers/milkdown/MilkdownEditor', () => () => null);
jest.mock('@extras/viewers/milkdown/MarkdownBookFiles', () => ({ readMarkdownBook: () => mockReadBook() }));
jest.mock('@extras/viewers/milkdown/MilkdownTextPane', () => ({ __esModule: true, default: function MockSourcePane({ fileId, markdown, onChange, registerView, restrictHeadings }: { restrictHeadings: boolean; fileId: string; markdown: string; onChange: (text: string) => void; registerView: (read: () => string) => void }) {
	const [text, setText] = useState(() => {
		mockMounts.push({ fileId, markdown });
		return markdown;
	});
	useEffect(() => { registerView(() => text); }, [registerView, text]);
	return <textarea aria-label='source' data-restricted={restrictHeadings} value={text} onChange={event => { setText(event.target.value); onChange(event.target.value); }} />;
} }));

beforeEach(() => {
	mockMounts.length = 0; mockHeadingRule.mockClear(); mockHostCoordinate = undefined;
	mockReadBook.mockReset().mockRejectedValue(new Error('not a book'));
	for (const fileId of ['article', 'catalog']) editorDraftService.discard({ projectId: 'switch-project', fileId });
});

test.each([
	['a/42', 'main.md', false, true],
	['a/42', 'README.md', false, false],
	['b/43', 'chapter.md', true, true],
	['b/43', 'notes.md', true, false],
	[undefined, 'chapter.md', true, true],
	[undefined, 'README.md', false, false],
] as const)('scopes the shared heading rule to authored documents: %s %s', async (coordinate, name, book, titled) => {
	mockHostCoordinate = coordinate;
	if (book) mockReadBook.mockResolvedValue({ catalog: { chapters: [{ path: 'chapter.md' }] } });
	render(<MilkdownViewer fileId='article' fileName={name} content={browserBytes('# Original\n')} />);
	expect(await screen.findByLabelText('source')).toHaveAttribute('data-restricted', String(titled));
	if (titled) expect(mockHeadingRule).toHaveBeenCalledWith(coordinate === 'a/42' ? 'external' : 'first-block');
	else expect(mockHeadingRule).not.toHaveBeenCalled();
});

test('isolates file-switch initialization and retains each unsaved draft instead of leaking the previous document', async () => {
	const articleText = '# Article\nOriginal';
	const article = { fileId: 'article', fileName: 'article.md', content: browserBytes(articleText) };
	const catalogText = '# Book\n\n- chapters/algebra.md\n';
	const catalog = { fileId: 'catalog', fileName: 'main.md', content: browserBytes(catalogText) };
	const view = render(<MilkdownViewer {...article} />);
	await waitFor(() => expect(screen.getByLabelText('source')).toHaveValue(articleText));
	fireEvent.change(screen.getByLabelText('source'), { target: { value: '# Article\nMy unsaved draft' } });
	view.rerender(<MilkdownViewer {...catalog} />);
	await waitFor(() => expect(screen.getByLabelText('source')).toHaveValue(catalogText));
	expect(mockMounts.filter(value => value.fileId === 'catalog').length).toBeGreaterThan(0);
	expect(mockMounts.filter(value => value.fileId === 'catalog').every(value => value.markdown === catalogText)).toBe(true);
	fireEvent.change(screen.getByLabelText('source'), { target: { value: catalogText + '\nBook note' } });
	view.rerender(<MilkdownViewer {...article} />);
	await waitFor(() => expect(screen.getByLabelText('source')).toHaveValue('# Article\nMy unsaved draft'));
	expect([...new Set(mockMounts.filter(value => value.fileId === 'article').map(value => value.markdown))]).toEqual([articleText, '# Article\nMy unsaved draft']);
	await waitFor(() => expect(editorDraftService.peek({ projectId: 'switch-project', fileId: 'catalog' })?.document.toString()).toBe(catalogText + '\nBook note'));
});
