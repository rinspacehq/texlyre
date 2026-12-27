// SPDX-License-Identifier: AGPL-3.0-or-later
import { load } from 'js-yaml';
import { parseRinspaceManifest } from '../../workspace/rinspace/RinspaceManifest';
import { parseMarkdownBookCatalog } from '../../viewers/milkdown/MarkdownBookCatalog';

export type AuthoringContext = { owner: string; repository: string; entry: string; catalog?: string; files: Set<string> };

function sourceHeadings(text: string) {
	const result: { line: number; level: number; heading: string }[] = [];
	let fence = '', first = 0;
	for (const [i, raw] of text.replace(/\r\n/g, '\n').split('\n').entries()) {
		if (!first && raw.trim()) first = i + 1;
		const boundary = raw.match(/^ {0,3}(`{3,}|~{3,})/);
		if (boundary) {
			if (!fence) fence = boundary[1];
			else if (boundary[1].startsWith(fence) && !raw.slice(boundary[0].length).trim()) fence = '';
			continue;
		}
		if (fence) continue;
		const match = raw.match(/^ {0,3}(#{1,6})(?:\s|$)/);
		if (match) result.push({ line: i + 1, level: match[1].length, heading: raw });
	}
	return { first, result };
}

// Compute a chapter number only from a valid catalog. File names and
// headings are not reliable evidence of position.
export function chapterNumbers(source: string) {
	const positions = new Map<string, string>();
	const path: number[] = [];
	try {
		for (const item of parseMarkdownBookCatalog(source).chapters) {
			path.length = item.level;
			path[item.level - 1] = (path[item.level - 1] ?? 0) + 1;
			positions.set(item.path, path.join('.'));
		}
	} catch { positions.clear(); }
	return positions;
}

export function addedChapters(before: string, after: string) {
	const existing = new Set<string>();
	try {
		for (const { path } of parseMarkdownBookCatalog(before).chapters) existing.add(path);
	} catch { /* A repaired catalog must also validate all its new references. */ }
	return parseMarkdownBookCatalog(after).chapters.map(item => item.path).filter(path => !existing.has(path));
}

export function validateAuthorEdit(project: AuthoringContext, path: string, before: string, after: string) {
	if (path === 'rinspace.yaml') {
		const old = load(before) as Record<string, unknown> | undefined;
		const next = load(after) as Record<string, unknown> | undefined;
		for (const key of ['metadata', 'postId', 'type', 'sourceVisibility', 'status']) {
			if (JSON.stringify(old?.[key]) !== JSON.stringify(next?.[key])) throw new Error('琳不能更改绑定、可见范围或发布状态。');
		}
		const build = parseRinspaceManifest(after, project.owner, project.repository, project.files);
		if (build.status === 'invalid') throw new Error(build.message);
		return;
	}
	if (!/\.md$/i.test(project.entry)) return;
	const book = project.owner === 'b';
	if (book && path === project.entry) {
		const catalog = parseMarkdownBookCatalog(after, new Set(Array.from(project.files, p => p.replace(/^\//, ''))));
		if (catalog.title && catalog.title !== before.trimStart().split('\n', 1)[0].replace(/^# /, '').trim())
			throw new Error('书名在 rinspace.yaml 的 title 字段维护。目录只列章节路径。');
		return;
	}
	if (book) {
		if (!project.catalog || !parseMarkdownBookCatalog(project.catalog).chapters.some(c => c.path === path)) return;
	} else if (project.owner !== 'a' || path !== project.entry) return;

	const invalid = (content: string) => {
		const { first, result } = sourceHeadings(content);
		return result.filter(h => h.level > 3 || h.level === 1 && !(book && h.line === first));
	};
	const original = invalid(before);
	for (const heading of invalid(after)) {
		const index = original.findIndex(h => h.heading === heading.heading);
		if (index < 0) throw new Error(path + ' 第 ' + heading.line + ' 行仅允许二、三级正文标题。' +
			(book ? '章名可在首个非空行使用一级标题。' : '作品标题在 rinspace.yaml 维护。'));
		original.splice(index, 1);
	}
}
