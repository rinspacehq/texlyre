// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useMemo, useState } from 'react';
import { fileStorageEventEmitter, fileStoreService } from '@/services/FileStoreService';
import { hostFileEditorService } from '@/services/HostFileEditorService';
import { pathIsPrivate, referencePath } from './RinspaceAgentFiles';
import { referenceKey, type Reference, type ReferencePolicy } from './RinspaceAgentPrompt';
import type { FileNode } from '@/types/files';

export function referenceCatalog(files: readonly FileNode[]) {
	const folders = new Map<string, string[]>(), documents: Reference[] = [], images: string[] = [];
	for (const file of files) {
		if (file.type !== 'file' || file.isDeleted) continue;
		const path = file.path.replace(/^\//, '');
		if (path.split('/').some(part => !part || part.startsWith('.')) || pathIsPrivate(path)) continue;
		if (/\.(?:jpe?g|webp|gif|png|svg|avif)$/i.test(path)) { images.push(path); continue; }
		if (!referencePath(file)) continue;
		documents.push({ path, fileId: file.id, modified: file.lastModified });
		let dir = '';
		for (const part of path.split('/').slice(0, -1)) {
			dir += part + '/';
			if (!folders.has(dir)) folders.set(dir, []);
			folders.get(dir)!.push(path);
		}
	}
	documents.sort((a, b) => a.path.localeCompare(b.path));
	return { folders, documents, images };
}

export function groupReference(path: string, files: string[]): Reference {
	const paths = files.slice().sort();
	let size = 0;
	const listed: string[] = [];
	for (const file of paths) {
		size += new TextEncoder().encode(file).length + 1;
		if (size > 4000 || listed.length >= 80) break;
		listed.push(file);
	}
	if (listed.length < paths.length) listed.push('…另有 ' + (paths.length - listed.length) + ' 个文件');
	return { path, location: paths.length + ' 个文件', text: listed.join('\n') };
}

export function useReferences(scope: string, projectId: string, pinned: Reference[], change: (next: Reference[]) => void) {
	const key = scope + ':references';
	const [revision, refresh] = useState(0);
	const [open, setOpen] = useState(false);
	const [files, load] = useState<FileNode[]>();
	const [error, notice] = useState('');
	const [initial] = useState<ReferencePolicy>(() => {
		try {
			const data = JSON.parse(sessionStorage.getItem(key) || 'null');
			if (Array.isArray(data?.excluded) && data.excluded.every((s: unknown) => typeof s === 'string'))
				return { exclusions: new Set<string>(data.excluded), outline: data.outline !== false };
		} catch { /* Optional preferences. */ }
		return { exclusions: new Set<string>(), outline: true };
	});
	const [outline, toggle] = useState(initial.outline);
	const [policy] = useState(() => {
		let enabled = initial.outline;
		return { exclusions: initial.exclusions, get outline() { return enabled; },
			toggle() { enabled = !enabled; return enabled; } };
	});
	const persist = () => {
		try {
			sessionStorage.setItem(key, JSON.stringify({ excluded: Array.from(policy.exclusions), outline: policy.outline }));
		} catch { /* Still enforced during this session. */ }
	};
	const needed = open || pinned.some(ref => ref.fileId || ref.path.endsWith('/'));
	useEffect(() => {
		if (!needed) return;
		return fileStorageEventEmitter?.onChange(change => {
			if (change.kind === 'structure' || pinned.some(p => p.fileId === change.fileId))
				refresh(n => n + 1);
		});
	}, [needed, pinned]);
	useEffect(() => {
		if (!needed || fileStoreService.getCurrentProjectId?.() !== projectId) return;
		let active = true;
		void fileStoreService.getAllFiles(false, false, false).then(all => {
			if (active && fileStoreService.getCurrentProjectId() === projectId) { load(all); notice(''); }
		}).catch(() => { if (active) notice('文件列表暂不可用'); });
		return () => { active = false; };
	}, [open, needed, projectId, revision]);
	const catalog = useMemo(() => referenceCatalog(files ?? []), [files]);
	const stale = (ref: Reference) => {
		if (!files) return false;
		if (ref.path.endsWith('/')) return groupReference(ref.path, catalog.folders.get(ref.path) ?? []).text !== ref.text;
		if (!ref.fileId) return false;
		const current = catalog.documents.find(d => d.fileId === ref.fileId);
		if (!current || current.path !== ref.path || (ref.modified !== undefined && current.modified !== ref.modified)) return true;
		if (ref.location?.endsWith(' 行')) return false;
		const live = ref.text && hostFileEditorService.read(projectId, ref.fileId);
		return Boolean(live !== undefined && ref.text && !live.includes(ref.text));
	};
	const exclude = (ref: Reference) => {
		policy.exclusions.add(referenceKey(ref));
		persist();
	};
	return { catalog, open, setOpen, error, policy, outline, stale, exclude,
		toggleOutline: () => {
			toggle(policy.toggle());
			persist();
		},
		update: (next: Reference[]) => {
			for (const ref of pinned) if (!next.includes(ref)) exclude(ref);
			change(next);
		},
	};
}
