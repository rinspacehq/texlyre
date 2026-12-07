// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import MilkdownViewer from '@extras/viewers/milkdown/MilkdownViewer';
import { editorDraftService } from '@src/services/EditorDraftService';

const mockMounts: Array<{ fileId: string; markdown: string }> = [];
const mockSettings = { getSetting: () => ({ value: false }) };
const mockProperties = { getProperty: () => 'text', setProperty: jest.fn(), registerProperty: jest.fn() };
jest.mock('@src/hooks/useSettings', () => ({ useSettings: () => mockSettings }));
jest.mock('@src/hooks/useProperties', () => ({ useProperties: () => mockProperties }));
jest.mock('@src/hooks/usePluginFileInfo', () => ({ usePluginFileInfo: (id: string, name: string) => ({ filePath: '/' + name, fileName: name, fileSize: 1 }) }));
jest.mock('@src/plugins/PluginRegistry', () => ({ pluginRegistry: { getWorkspaceExtensions: () => ({}) } }));
jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'switch-project', updateFileContent: jest.fn(async () => ({})) } }));
jest.mock('@src/services/HostFileEditorService', () => ({ hostFileEditorService: { registerAdapter: () => () => {} } }));
jest.mock('@extras/viewers/milkdown/imageResolver', () => ({ createImageResolver: () => ({ dispose: () => {} }) }));
jest.mock('@extras/viewers/milkdown/toolbar/pasteUpload', () => ({ createMilkdownPasteHandler: () => undefined }));
jest.mock('@extras/viewers/milkdown/settings', () => ({ getEnabledMilkdownPluginIds: () => new Set() }));
jest.mock('@extras/viewers/milkdown/MilkdownEditor', () => () => null);
jest.mock('@extras/viewers/milkdown/MarkdownBookFiles', () => ({ readMarkdownBook: () => Promise.reject(new Error('not a book')) }));
jest.mock('@extras/viewers/milkdown/MilkdownTextPane', () => ({ __esModule: true, default: (props: { fileId: string; markdown: string; onChange: (text: string) => void; registerView: (read: () => string) => void }) => {
	const [text, setText] = useState(() => {
		mockMounts.push({ fileId: props.fileId, markdown: props.markdown });
		return props.markdown;
	});
	useEffect(() => { props.registerView(() => text); }, [props.registerView, text]);
	return <textarea aria-label='source' value={text} onChange={event => { setText(event.target.value); props.onChange(event.target.value); }} />;
} }));

beforeEach(() => { mockMounts.length = 0; for (const fileId of ['article', 'catalog']) editorDraftService.discard({ projectId: 'switch-project', fileId }); });

test('isolates file-switch initialization and retains each unsaved draft instead of leaking the previous document', async () => {
	const article = { fileId: 'article', fileName: 'article.md', content: '# Article\nOriginal' };
	const catalog = { fileId: 'catalog', fileName: 'main.md', content: '# Book\n\n- chapters/algebra.md\n' };
	const view = render(<MilkdownViewer {...article} />);
	await screen.findByDisplayValue(article.content);
	fireEvent.change(screen.getByLabelText('source'), { target: { value: '# Article\nMy unsaved draft' } });
	view.rerender(<MilkdownViewer {...catalog} />);
	await screen.findByDisplayValue(catalog.content);
	expect(mockMounts.filter(value => value.fileId === 'catalog')).toEqual([{ fileId: 'catalog', markdown: catalog.content }]);
	fireEvent.change(screen.getByLabelText('source'), { target: { value: catalog.content + '\nBook note' } });
	view.rerender(<MilkdownViewer {...article} />);
	await screen.findByDisplayValue('# Article\nMy unsaved draft');
	expect(mockMounts.filter(value => value.fileId === 'article').map(value => value.markdown)).toEqual([article.content, '# Article\nMy unsaved draft']);
	await waitFor(() => expect(editorDraftService.peek({ projectId: 'switch-project', fileId: 'catalog' })?.document.toString()).toBe(catalog.content + '\nBook note'));
});
