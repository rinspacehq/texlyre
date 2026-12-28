// SPDX-License-Identifier: AGPL-3.0-or-later
import { deleteDB } from 'idb';
import { serialize, deserialize } from 'node:v8';

import { FileStoreService } from '@src/services/FileStoreService';
import { fileHandlerService } from '@src/services/FileHandlerService';
import { quotaService } from '@src/services/QuotaService';
import type { FileNode } from '@src/types/files';

jest.mock('@src/services/FileHandlerService', () => ({
	fileHandlerService: {
		mirrorFiles: jest.fn(async () => ({ entries: [{ reason: 'not-linked' }] })),
		removeFromDisk: jest.fn(async () => undefined),
	},
}));

const projectId = 'conditional-agent-structure';
let first: FileStoreService;
let second: FileStoreService;

const textFile = (
	id: string,
	path: string,
	content: string,
	extra: Partial<FileNode> = {},
): FileNode => ({
	id,
	name: path.split('/').at(-1) ?? path,
	path,
	type: 'file',
	content,
	size: new TextEncoder().encode(content).byteLength,
	lastModified: 1,
	isDeleted: false,
	isBinary: false,
	mimeType: 'text/plain',
	...extra,
});

beforeEach(async () => {
	jest.clearAllMocks();
	jest.spyOn(quotaService, 'ensureSpace').mockResolvedValue();
	first = new FileStoreService();
	second = new FileStoreService();
	first.setProjectId(projectId);
	second.setProjectId(projectId);
	await first.initialize();
	await second.initialize();
});

afterEach(async () => {
	await first.cleanup();
	await second.cleanup();
	jest.restoreAllMocks();
	await deleteDB(`texlyre-project-${projectId}`);
});

test('rejects an asset write if the project changes while quota checking is pending', async () => {
	let finishQuota!: () => void;
	jest.mocked(quotaService.ensureSpace).mockImplementationOnce(() => new Promise<void>(resolve => { finishQuota = resolve; }));
	const write = first.createFileIfAbsent(textFile('pending-image', '/assets/pending.svg', '<svg/>'));
	first.setProjectId('different-project');
	finishQuota();
	await expect(write).rejects.toThrow('Workspace changed');
	expect(await second.getFileByPath('/assets/pending.svg')).toBeUndefined();
});

test('atomically creates nested text paths without overwriting a competing writer', async () => {
	const results = await Promise.all([
		first.createTextFileIfAbsent(textFile('agent-a', '/chapters/new.tex', 'Agent A')),
		second.createTextFileIfAbsent(textFile('agent-b', '/chapters/new.tex', 'Agent B')),
	]);
	expect(results.map((result) => result.status).sort()).toEqual(['conflict', 'created']);

	const stored = await first.getFileByPath('/chapters/new.tex');
	expect(['Agent A', 'Agent B']).toContain(stored?.content);
	expect((await first.getFileByPath('/chapters'))?.type).toBe('directory');
	expect(
		(await first.getAllFiles(false)).filter((file) => file.path === '/chapters/new.tex'),
	).toHaveLength(1);
});

test('moves one unchanged linked text file with a stable ID and nested parent transaction', async () => {
	const source = textFile('main', '/main.tex', '正文 $x^2$', {
		documentId: 'document-main',
	});
	await first.db?.put('files', source);

	await expect(
		second.moveTextFileIfUnchanged(
			'main',
			'/main.tex',
			'正文 $x^2$',
			'/parts/renamed.typ',
		),
	).resolves.toMatchObject({
		status: 'updated',
		file: {
			id: 'main',
			path: '/parts/renamed.typ',
			name: 'renamed.typ',
			documentId: 'document-main',
			content: '正文 $x^2$',
		},
	});
	expect(await first.getFileByPath('/main.tex')).toBeUndefined();
	expect((await first.getFileByPath('/parts'))?.type).toBe('directory');
});

test('rejects move and delete after a concurrent content or target-path change', async () => {
	const source = textFile('main', '/main.tex', 'baseline');
	await first.db?.put('files', source);
	await first.db?.put(
		'files',
		textFile('main', '/main.tex', 'new user content', { lastModified: 2 }),
	);

	await expect(
		second.moveTextFileIfUnchanged('main', '/main.tex', 'baseline', '/renamed.tex'),
	).resolves.toEqual({ status: 'conflict' });
	await expect(
		second.deleteTextFileIfUnchanged('main', '/main.tex', 'baseline'),
	).resolves.toEqual({ status: 'conflict' });
	expect(await first.getFileByPath('/main.tex')).toMatchObject({
		content: 'new user content',
		isDeleted: false,
	});

	await first.db?.put('files', textFile('target', '/renamed.tex', 'target'));
	await expect(
		second.moveTextFileIfUnchanged(
			'main',
			'/main.tex',
			'new user content',
			'/renamed.tex',
		),
	).resolves.toEqual({ status: 'conflict' });
	expect((await first.getFileByPath('/renamed.tex'))?.content).toBe('target');
});

test('keeps a recoverable tombstone and conditionally restores it', async () => {
	const source = textFile('main', '/main.tex', 'recover me', {
		documentId: 'document-main',
	});
	await first.db?.put('files', source);
	await expect(
		second.deleteTextFileIfUnchanged('main', '/main.tex', 'recover me'),
	).resolves.toMatchObject({ status: 'updated', file: { isDeleted: true } });
	expect(await first.getFile('main')).toMatchObject({
		isDeleted: true,
		content: 'recover me',
		documentId: 'document-main',
	});

	await expect(
		first.restoreTextFileIfDeleted('main', '/main.tex', 'recover me'),
	).resolves.toMatchObject({ status: 'updated', file: { isDeleted: false } });
	expect(await second.getFileByPath('/main.tex')).toMatchObject({ content: 'recover me' });
});

test('rolls the browser tombstone back when a native deletion fails', async () => {
	const source = textFile('main', '/main.tex', 'do not lose');
	await first.db?.put('files', source);
	jest.mocked(fileHandlerService.removeFromDisk).mockRejectedValueOnce(
		new DOMException('permission revoked', 'NotAllowedError'),
	);

	await expect(
		second.deleteTextFileIfUnchanged('main', '/main.tex', 'do not lose'),
	).rejects.toThrow('permission revoked');
	expect(await first.getFile('main')).toMatchObject({
		isDeleted: false,
		content: 'do not lose',
	});
});

test('conditionally imports a binary asset without overwriting a competing image', async () => {
	jest.spyOn(global, 'structuredClone').mockImplementation(value => deserialize(serialize(value)));
	const bytes = new Uint8Array([137, 80, 78, 71, 0, 1, 2]).buffer;
	const asset: FileNode = { id: 'image-asset', path: '/assets/images/image.png', name: 'image.png', type: 'file', content: bytes, isBinary: true, mimeType: 'image/png', lastModified: 1 };
	expect((await first.createFileIfAbsent(asset)).status).toBe('created');
	expect((await second.createFileIfAbsent({ ...asset, id: 'competing', content: new Uint8Array([9]).buffer })).status).toBe('conflict');
	expect(new Uint8Array((await first.getFileByPath('/assets/images/image.png'))?.content as ArrayBuffer)).toEqual(new Uint8Array(bytes));
	await expect(first.createTextFileIfAbsent({ ...asset, path: '/binary.txt' })).rejects.toThrow('Only UTF-8');
});

test('conditional image removal keeps edited and referenced files and never races another tab', async () => {
	jest.spyOn(global, 'structuredClone').mockImplementation(value => deserialize(serialize(value)));
	const data = new Uint8Array([137, 80, 78, 71]).buffer;
	const path = '/assets/diagram.png';
	const asset: FileNode = { id: 'art', path, name: 'diagram.png', isBinary: true, type: 'file', content: data, lastModified: 1 };
	expect((await first.createFileIfAbsent(asset)).status).toBe('created');
	const unused = (file?: FileNode) => !String(file?.content).includes('diagram');
	expect((await first.deleteAssetIfUnchanged('art', path, new Uint8Array([1, 2, 3, 4]).buffer, unused)).status).toBe('conflict');
	await second.createTextFileIfAbsent(textFile('source', '/main.md', '![](assets/diagram.png)'));
	expect((await first.deleteAssetIfUnchanged('art', path, data, unused)).status).toBe('conflict');
	expect(await first.getFileByPath(path)).toBeTruthy();
	await second.deleteTextFileIfUnchanged('source', '/main.md', '![](assets/diagram.png)');
	expect((await first.deleteAssetIfUnchanged('art', path, data, () => false)).status).toBe('conflict');
	expect((await first.deleteAssetIfUnchanged('art', path, data, unused)).status).toBe('updated');
});

test('parallel checkout reuses each parent across separate IndexedDB connections', async () => {
	await Promise.all([
		first.createDirectoryPath('/assets/images/a.svg'),
		second.createDirectoryPath('/assets/images/b.svg'),
		first.createDirectoryPath('/assets/quiver/c.tex'),
	]);
	const paths = (await second.getAllFiles()).map(entry => entry.path).sort();
	expect(paths).toEqual(['/assets', '/assets/images', '/assets/quiver']);
});

test('a legacy duplicate folder is attached once with its children and both records survive', async () => {
	const dir = textFile('old', '/assets', '', { type: 'directory' });
	const files = [dir, { ...dir, id: 'new' }, textFile('one', '/assets/a.txt', 'a')];
	jest.spyOn(first, 'getAllFiles').mockResolvedValue(files);
	const tree = await first.buildFileTree();
	expect(tree).toHaveLength(1);
	expect(tree[0].children?.map(node => node.name)).toEqual(['a.txt']);
	expect(files).toHaveLength(3);
});
