// SPDX-License-Identifier: AGPL-3.0-or-later
import type { HostContext } from '@/workspace/contracts';
import { fileStoreService } from '@/services/FileStoreService';
import { collabService } from '@/services/CollabService';
import { editorDraftService } from '@/services/EditorDraftService';
import { loadRinspaceSession } from '../../workspace/rinspace/RinspaceSession';
import { loadSynchronizedAgentBinding } from './RinspaceAgentBinding';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';

export const providers = {
	papers: { title: '论文', site: 'api.crossref.org', link: 'doi.org' },
	math: { title: 'MathWorld', site: 'mathworld.wolfram.com', link: 'mathworld.wolfram.com' },
	met: { title: '大都会艺术博物馆藏品', site: 'collectionapi.metmuseum.org · images2.metmuseum.org', link: 'www.metmuseum.org' },
	wiki: { title: '中文维基百科', site: 'zh.wikipedia.org', link: 'zh.wikipedia.org' },
	repos: { title: '公共仓库', site: 'api.github.com', link: 'github.com' },
	commons: { title: 'Commons 图片', site: 'commons.wikimedia.org · upload.wikimedia.org', link: 'commons.wikimedia.org' },
};
export type SourceKey = keyof typeof providers;
export type Evidence = {
	url: string; title: string; author: string; location: string; excerpt: string;
	license?: string; data?: string; media?: string;
};
export type Research = { kind: SourceKey; at: string; records: Evidence[] };
type Host = Omit<RinspaceAgentToolHost, 'runId'>;

export function acceptedResult(value: Research, key: SourceKey) {
	if (!value || value.kind !== key || !Array.isArray(value.records) || !value.records.length || value.records.length > 4 ||
		!Number.isFinite(Date.parse(value.at))) return false;
	return value.records.every(item => {
		if (!item || ![item.title, item.url, item.author, item.location, item.excerpt, item.license ?? '']
			.every(v => typeof v === 'string' && v.length <= 1600)) return false;
		try {
			const link = new URL(item.url);
			if (link.protocol !== 'https:' || link.host !== providers[key].link || link.username || link.password) return false;
		} catch { return false; }
		if (key !== 'commons' && key !== 'met') return !item.media && !item.data;
		return !!item.license && !!item.author && (item.media === 'image/jpeg' || item.media === 'image/png')
			&& typeof item.data === 'string' && item.data.length <= 4 * 1024 * 1024 && item.data.length > 16 &&
			(item.media === 'image/png' ? item.data.startsWith('iVBORw0KGgo') : item.data.startsWith('/9j/'));
	});
}

export async function research(context: Extract<HostContext, { mode:'managed' }>, projectId: string, kind: SourceKey,
	term: string, signal: AbortSignal): Promise<Research> {
	const binding = await loadSynchronizedAgentBinding(context, projectId, signal);
	const session = await loadRinspaceSession(fetch, signal);
	signal.throwIfAborted();
	if (session.user.id !== context.identity.actorId || fileStoreService.getCurrentProjectId() !== projectId)
		throw new Error('账号或项目已变化。');
	const response = await fetch('/rinspace/api/editor/v1/agent/research', {
		signal, credentials:'include', method: 'POST', cache: 'no-store', redirect: 'error',
		headers: { Accept:'application/json', 'Content-Type':'application/json', 'X-Rinspace-CSRF': session.csrfToken },
		body: JSON.stringify({ requestId: crypto.randomUUID(), projectId, binding, confirmed: true, query: { kind, term } }),
	});
	if (!response.ok) throw new Error('未取得资料。');
	const value = await response.json();
	signal.throwIfAborted();
	if (!acceptedResult(value, kind)) throw new Error('证据不完整。');
	return value;
}

export function relativeReference(source: string, path: string) {
	if (!source || source.split('/').some(part => !part || part.startsWith('.')) ||
		!/^assets\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.(png|jpg)$/.test(path)) return;
	const parent = source.split('/').slice(0, -1);
	const parts = path.split('/');
	while (parent.length && parent[0] === parts[0]) { parent.shift(); parts.shift(); }
	const url = '../'.repeat(parent.length) + parts.join('/');
	if (/\.md$/i.test(source)) return '![](' + url + ')';
	if (/\.typ$/i.test(source)) return '#image("' + url + '")';
	if (/\.tex$/i.test(source)) return '\\includegraphics{' + url + '}';
}

export type ImportReceipt = { path: string; id: string; bytes: ArrayBuffer };
export async function importRaster(host: Host, value: Research, record: Evidence, name: string): Promise<ImportReceipt> {
	if (!['commons', 'met'].includes(value.kind) || !acceptedResult(value, value.kind) || !value.records.includes(record) || !record.data ||
		!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) throw new Error('无效的资源或文件名。');
	const file = name + (record.media === 'image/png' ? '.png' : '.jpg');
	const path = 'assets/' + file;
	const binary = atob(record.data);
	const buffer = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
	if (!host.isActive() || fileStoreService.getCurrentProjectId() !== host.projectId) throw new Error('项目已切换。');
	const result = await fileStoreService.createFileIfAbsent({ type: 'file', path: '/' + path, id: crypto.randomUUID(),
		isBinary: true, mimeType: record.media, lastModified: Date.now(), name: file, content: buffer.buffer, size: buffer.byteLength });
	if (result.status !== 'created') throw new Error('已有同名文件，未覆盖。');
	return { path, id: result.file.id, bytes: buffer.buffer };
}

export async function undoRaster(host: Host, asset: ImportReceipt) {
	const { projectId } = host;
	const active = () => host.isActive() && fileStoreService.getCurrentProjectId() === projectId;
	if (!active()) return false;
	const stem = asset.path.slice('assets/'.length, -4).toLowerCase();
	const unused = (s?: string) => s === undefined || !s.toLowerCase().includes(stem);
	const drafts = new Map<string, string | undefined>();
	const files = await fileStoreService.getAllFiles(false, false, false);
	if (!active() || files.length > 2048) return false;
	for (const file of files) {
		if (!active()) return false;
		if (file.isDeleted || !file.documentId || file.type !== 'file') continue;
		const text = await collabService.readDocumentContent(projectId, file.documentId);
		if (!unused(text)) return false;
		drafts.set(file.id, text);
	}
	return (await fileStoreService.deleteAssetIfUnchanged(asset.id, '/' + asset.path, asset.bytes, file => {
		if (!active()) return false;
		if (!file) return host.getDocuments().every(doc => unused(doc.content));
		if (file.documentId && !drafts.has(file.id)) return false;
		if (file.isBinary) return true;
		const saved = typeof file.content === 'string' ? file.content :
			file.content ? new TextDecoder('utf-8', { fatal: true }).decode(file.content) : undefined;
		return saved !== undefined && unused(saved) && unused(host.readOpenFileContent(file.id)) &&
			unused(editorDraftService.peek({ projectId, fileId: file.id })?.document.toString());
	})).status === 'updated';
}
