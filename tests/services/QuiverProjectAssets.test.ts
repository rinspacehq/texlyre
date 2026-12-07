// SPDX-License-Identifier: AGPL-3.0-or-later
import { deserialize, serialize } from 'node:v8';
import { deleteDB } from 'idb';
import { fileStoreService } from '@src/services/FileStoreService';
import { quotaService } from '@src/services/QuotaService';
import { loadRinspaceSession } from '@extras/workspace/rinspace/RinspaceSession';
import { createQuiverProjectAssets, parseQuiverSource, quiverRelativePath } from '@extras/viewers/milkdown/QuiverProjectAssets';

jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: jest.fn() }));
jest.mock('@src/services/FileHandlerService', () => ({ fileHandlerService: { mirrorFiles: jest.fn(async () => ({ entries: [{ reason: 'not-linked' }] })), removeFromDisk: jest.fn() } }));
const projectId = 'quiver-project-assets';
const source = '\\begin{tikzcd}[column sep=large] A \\ar[r] & B \\end{tikzcd}';

test('keeps nested TikZ option brackets separate from the diagram body', () => {
  expect(parseQuiverSource('\\begin{tikzcd} [cells={nodes={draw=[red]}},column sep=large] A & B \\end{tikzcd}'))
    .toEqual({ options: 'cells={nodes={draw=[red]}},column sep=large', body: 'A & B' });
  expect(() => parseQuiverSource('\\begin{tikzcd}[cells=[red] A & B \\end{tikzcd}')).toThrow();
});
beforeEach(async () => {
  jest.spyOn(global, 'structuredClone').mockImplementation(value => deserialize(serialize(value)));
  jest.spyOn(quotaService, 'ensureSpace').mockResolvedValue();
  jest.mocked(loadRinspaceSession).mockResolvedValue({ user: { id: 'alice' }, csrfToken: 'proof' } as never);
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>' }) })) as never;
  fileStoreService.setProjectId(projectId); await fileStoreService.initialize();
});
afterEach(async () => { fileStoreService.cleanup(); await deleteDB(`texlyre-project-${projectId}`); jest.restoreAllMocks(); });

test('renders through the author API and stores both diagram source and preview as real project files', async () => {
  const result = await createQuiverProjectAssets(projectId, source, new AbortController().signal);
  expect((await fileStoreService.getFileByPath(`/${result.sourcePath}`))?.content).toBe(source);
  expect((await fileStoreService.getFileByPath(`/${result.svgPath}`))?.content).toContain('<svg');
  expect(quiverRelativePath('/chapters/nested/one.md', result.svgPath)).toBe(`../../${result.svgPath}`);
  expect(fetch).toHaveBeenCalledWith('/api/author/diagrams/tikzcd', expect.objectContaining({ credentials: 'include', body: JSON.stringify({ options: 'column sep=large', body: 'A \\ar[r] & B' }) }));
});

test('rejects invalid source, failed renders, and actor changes before writing project assets', async () => {
  expect(() => parseQuiverSource('not a diagram')).toThrow();
  jest.mocked(fetch).mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'renderer unavailable' }) } as never);
  await expect(createQuiverProjectAssets(projectId, source, new AbortController().signal)).rejects.toThrow('renderer unavailable');
  jest.mocked(loadRinspaceSession).mockResolvedValueOnce({ user: { id: 'alice' } } as never).mockResolvedValueOnce({ user: { id: 'bob' } } as never);
  await expect(createQuiverProjectAssets(projectId, source, new AbortController().signal)).rejects.toThrow('account');
  expect(await fileStoreService.getAllFiles()).toHaveLength(0);
});
