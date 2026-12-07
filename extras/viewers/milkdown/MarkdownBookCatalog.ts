// SPDX-License-Identifier: AGPL-3.0-or-later
// Product format: Renderer docs/markdown-books.md. This is a file view, not a DB.
export interface MarkdownChapter { path: string; level: number }
export interface MarkdownBookCatalog { title: string; chapters: MarkdownChapter[] }

export function validateChapterPath(path: string): void {
	if (!path || path.startsWith('/') || !path.endsWith('.md') || path === 'main.md' ||
		/[\t\r\n\0\\:]/.test(path) || path.split('/').some(part => !part || part.startsWith('.')))
		throw new Error(`Invalid chapter path: ${path}`);
}

export function parseMarkdownBookCatalog(source: string, files?: ReadonlySet<string>): MarkdownBookCatalog {
	const catalog: MarkdownBookCatalog = { title: '', chapters: [] };
	const seen = new Set<string>();
	let previous = 0;
	for (const [index, raw] of source.replace(/\r\n/g, '\n').split('\n').entries()) {
		if (!raw.trim()) continue;
		if (!catalog.title && !catalog.chapters.length && raw.startsWith('# ') && raw.slice(2).trim() && !/[\t\r\0]/.test(raw)) {
			catalog.title = raw.slice(2).trim(); continue;
		}
		const match = /^( *)- (.+)$/.exec(raw);
		const level = match ? match[1].length / 2 + 1 : 0;
		if (!match || !Number.isInteger(level) || level > 6 || level > previous + 1)
			throw new Error(`main.md:${index + 1}: expected a chapter path with two spaces per level`);
		const path = match[2].trim();
		validateChapterPath(path);
		if (seen.has(path)) throw new Error(`Repeated chapter path: ${path}`);
		if (files && !files.has(path)) throw new Error(`Missing chapter: ${path}`);
		seen.add(path); previous = level;
		catalog.chapters.push({ path, level });
		if (catalog.chapters.length > 512) throw new Error('main.md exceeds 512 chapters');
	}
	if (!catalog.chapters.length) throw new Error('main.md requires at least one chapter');
	return catalog;
}

export function serializeMarkdownBookCatalog(catalog: MarkdownBookCatalog): string {
	if (/[\r\n\0]/.test(catalog.title)) throw new Error('Invalid book title');
	const body = `${catalog.title ? `# ${catalog.title}\n\n` : ''}${catalog.chapters.map(chapter =>
		`${'  '.repeat(chapter.level - 1)}- ${chapter.path}`).join('\n')}\n`;
	parseMarkdownBookCatalog(body);
	return body;
}

/** Move one chapter and its subtree, preserving relative child levels. */
export function moveMarkdownChapter(catalog: MarkdownBookCatalog, index: number, direction: -1 | 1): MarkdownBookCatalog {
	const chapters = catalog.chapters.map(chapter => ({ ...chapter }));
	const level = chapters[index]?.level;
	if (!level) return catalog;
	let end = index + 1;
	while (end < chapters.length && chapters[end].level > level) end++;
	if (direction < 0) {
		let start = index - 1;
		while (start >= 0 && chapters[start].level > level) start--;
		if (start < 0 || chapters[start].level !== level) return catalog;
		chapters.splice(start, end - start, ...chapters.slice(index, end), ...chapters.slice(start, index));
	} else {
		if (end >= chapters.length || chapters[end].level !== level) return catalog;
		let nextEnd = end + 1;
		while (nextEnd < chapters.length && chapters[nextEnd].level > level) nextEnd++;
		chapters.splice(index, nextEnd - index, ...chapters.slice(end, nextEnd), ...chapters.slice(index, end));
	}
	const next = { ...catalog, chapters };
	serializeMarkdownBookCatalog(next);
	return next;
}

export function indentMarkdownChapter(catalog: MarkdownBookCatalog, index: number, delta: -1 | 1): MarkdownBookCatalog {
	const chapters = catalog.chapters.map(chapter => ({ ...chapter }));
	const level = chapters[index]?.level;
	if (!level || level + delta < 1 || level + delta > 6) return catalog;
	let end = index + 1;
	while (end < chapters.length && chapters[end].level > level) end++;
	for (let offset = index; offset < end; offset++) chapters[offset].level += delta;
	const next = { ...catalog, chapters };
	serializeMarkdownBookCatalog(next);
	return next;
}
