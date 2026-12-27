// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseMarkdownBookCatalog } from '../../viewers/milkdown/MarkdownBookCatalog';
import { isTemporaryFile, isBinaryFile } from '@/utils/fileUtils';

const generatedSuffixes = [
	'.aux',
	'.bbl',
	'.bcf',
	'.fdb_latexmk',
	'.fls',
	'.log',
	'.out',
	'.run.xml',
	'.synctex',
	'.synctex.gz',
	'.toc',
];

export function pathIsPrivate(path: string): boolean {
	const storePath = `/${path}`;
	const lower = path.toLowerCase();
	const base = lower.split('/').at(-1) ?? '';
	return (
		isTemporaryFile(storePath) ||
		base === '.ds_store' ||
		/^(?:\.env(?:\..+)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|ecdsa|ed25519)|credentials\.json|.+\.(?:key|p12|pfx|pem))$/.test(base) ||
		generatedSuffixes.some((suffix) => base.endsWith(suffix)) ||
		lower
			.split('/')
			.some((part) =>
				['.cache', '.git', '.svn', '.texlyre', 'node_modules'].includes(part),
			)
	);
}

export function referencePath(file?: { type: string; path: string; isBinary?: boolean; isDeleted?: boolean }) {
	if (!file || file.type !== 'file' || file.isDeleted || file.isBinary) return;
	const path = file.path.replace(/^\//, '');
	if (path.length > 1024 || path.includes('\\') || Array.from(path).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || /^[A-Za-z]:/.test(path) ||
		path.split('/').some(p => !p || p === '.' || p === '..') ||
		pathIsPrivate(path) || isBinaryFile(path)) return;
	return path;
}

// These are navigation hints. The model must still read the target before
// using a line number or editing. Never send arbitrary text from the source.
export function orderedSources(entry: string, body: string, visible: Set<string>) {
	if (entry.endsWith('.md')) {
		try {
			return parseMarkdownBookCatalog(body, visible).chapters;
		} catch { return []; }
	}
	const paths: { path: string; level: number }[] = [];
	const typst = entry.endsWith('.typ');
	const dir = entry.slice(0, entry.lastIndexOf('/') + 1);
	for (const line of body.split('\n')) {
		const text = line.split(typst ? '//' : '%', 1)[0];
		const pattern = typst ? /#include\s+"([^"]+)"/g : /\\(?:include|input)\s*\{([^}]+)\}/g;
		for (const match of text.matchAll(pattern)) {
			const path = dir + match[1].replace(/^\.\//, '');
			if (visible.has(path)) paths.push({ path, level: 1 });
			else if (!typst && visible.has(path + '.tex')) paths.push({ path: path + '.tex', level: 1 });
		}
	}
	return paths;
}

// A small hint for discovery only. It never authorizes a write or substitutes
// for a versioned read of the file. Avoid sending contents, IDs or metadata.
export function projectOutline(
	files: readonly { id: string; documentId?: string; type: string; path: string; isDeleted?: boolean; isBinary?: boolean }[],
	editor?: { fileId?: string; documentId?: string },
	source?: { entry: string; body?: string },
): string {
	const paths: string[] = [];
	let active: string | undefined;
	for (const file of files) {
		const path = referencePath(file);
		if (!path || path.split('/').some(segment => segment.startsWith('.'))) continue;
		if (editor?.fileId ? file.id === editor.fileId : editor?.documentId && file.documentId === editor.documentId)
			active = path;
		paths.push(path);
	}
	if (!paths.length) return '';
	const rank = (path: string) => /^(?:rinspace\.ya?ml|main\.(?:tex|md|typ)|index\.md)$/i.test(path)
		? 0 : /\.(?:md|tex|typ|bib|ya?ml)$/i.test(path) ? 1 : 2;
	paths.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
	const encoder = new TextEncoder();
	const size = (v: unknown) => encoder.encode(JSON.stringify(v)).byteLength;
	if (active && size(active) > 1024) active = undefined;
	const visible = new Set(paths);
	const entry = source && visible.has(source.entry) && size(source.entry) <= 512 ? source.entry : undefined;
	const ordered = entry && source?.body ? orderedSources(entry, source.body, visible) : [];
	const outline = {
		active, entry, paths: [] as string[], partial: false,
		orderedSources: ordered.length ? [] as typeof ordered : undefined,
	};
	let remaining = 2048 - size(outline);
	const listed = new Set([active, entry]);
	for (const item of ordered) {
		const cost = size(item) + 1;
		if (cost > remaining) { outline.partial = true; break; }
		outline.orderedSources?.push(item);
		listed.add(item.path);
		remaining -= cost;
	}
	for (const path of paths) {
		if (listed.has(path)) continue;
		const cost = size(path) + 1;
		if (cost > remaining) { outline.partial = true; continue; }
		outline.paths.push(path);
		remaining -= cost;
	}
	return JSON.stringify(outline);
}
