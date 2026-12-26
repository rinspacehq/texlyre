// SPDX-License-Identifier: AGPL-3.0-or-later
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
