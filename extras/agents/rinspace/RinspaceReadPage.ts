// SPDX-License-Identifier: AGPL-3.0-or-later
// Budget the JSON on the wire, including escapes, line labels and the continuation.
export const toolResultBytes = 64 * 1024;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export function readPage(
	record: { path: string; fileId: string; bytes: number; contentSha256: string; content: string },
	startLine: number, startColumn: number, requestedEnd: number | undefined, budget: number,
) {
	const { path, fileId, bytes: fileBytes, contentSha256 } = record;
	const lines = record.content.split('\n');
	const last = Math.min(requestedEnd ?? lines.length, lines.length);
	const first = lines[startLine - 1];
	if (first === undefined || startColumn > first.length + 1 ||
		/^[\uDC00-\uDFFF]/.test(first.slice(startColumn - 1))) return null;
	const source = lines.slice(startLine - 1, last).join('\n').slice(startColumn - 1);
	const page = (stop: number) => {
		const content = source.slice(0, stop);
		const rows = content.split('\n');
		const endLine = startLine + rows.length - 1;
		const column = rows[rows.length - 1].length + (endLine === startLine ? startColumn : 1);
		const next = stop === source.length ? undefined : {
			path, startLine: endLine + (source[stop] === '\n' ? 1 : 0),
			startColumn: source[stop] === '\n' ? 1 : column, endLine: last,
		};
		const numberedContent = rows.map((row, index) => (startLine + index) + ' | ' + row).join('\n');
		return { fileId, path, bytes: fileBytes, contentSha256, totalLines: lines.length,
			startLine, startColumn, endLine, numberedContent, next };
	};
	let end = Math.min(budget, source.length);
	if (bytes(page(end)) > budget) {
		let low = 0;
		while (low < end) {
			const mid = Math.ceil((end + low) / 2);
			if (bytes(page(mid)) <= budget) low = mid;
			else end = mid - 1;
		}
	}
	// Finish at a line boundary when practical. One very long line can span several pages.
	if (end < source.length) {
		const lf = source.lastIndexOf('\n', end - 1);
		if (lf > end / 2) end = lf;
		if (end && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
	}
	if (end === 0 && source.length) return null;
	const result = page(end);
	if (bytes(result) > budget) return null;
	// Small in-process tool results also expose raw content for existing editor clients.
	const raw = { ...result, content: source.slice(0, end) };
	return bytes(raw) <= Math.min(4096, budget) ? raw : result;
}
