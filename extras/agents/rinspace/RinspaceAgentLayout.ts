// SPDX-License-Identifier: AGPL-3.0-or-later
export type Box = { x: number; y: number; w: number; h: number };
export type PaperText = Box & { value: string };
export type LayoutCheck = { title?: string; header?: string; contents?: string };
export type Alert = { reason: string; box?: Box; source?: { file: string; line: number } };
const compact = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
export function inspectPage(page: number, width: number, height: number, items: PaperText[], expected: LayoutCheck) {
	const alerts: Alert[] = [];
	const visible = items.filter(i => i.value.trim() && [i.x, i.y, i.w, i.h].every(Number.isFinite));
	if (!visible.length) return [{ reason: '无可核对的文本层，请检查页面图像。' }] as Alert[];
	const compare = (label: string, needle: string | undefined, start: number, end: number) => {
		if (!needle?.trim()) return;
		const region = visible.filter(i => i.y >= start && i.y < end);
		if (!compact(region.map(i => i.value).join('')).includes(compact(needle)))
			alerts.push({ reason: label + '所在区域未匹配预期文字。', box: { x: 0, y: start, w: width, h: end - start } });
	};
	if (page === 1) compare('标题', expected.title, 0, height * .4);
	if (page > 1) compare('页眉', expected.header, 0, height * .13);
	compare('目录项', expected.contents, 0, height);
	for (const item of visible) {
		if (item.x >= -1 && item.x + item.w <= width + 1 && item.y >= -1 && item.y + item.h <= height + 1) continue;
		const { x, y, w, h } = item;
		alerts.push({ reason: '文字或公式可能超出页面边界。', box: { x, y, w, h } });
		if (alerts.length >= 12) break;
	}
	return alerts;
}

export function layoutWarnings(log: string, mainFile: string): Alert[] {
	const result: Alert[] = [];
	for (const line of log.slice(0, 1024 * 1024).split(/\r?\n/)) {
		const missing = /(?:not found|does not exist|failed to (?:load|read)|缺失|找不到)/i.test(line) &&
			/(?:\.(png|jpe?g|svg|webp|pdf)\b|image|graphic|图片)/i.test(line);
		if (!missing && !/Overfull \\[hv]box|content overflows|溢出/i.test(line)) continue;
		const at = line.match(/\b(?:at lines?|on input line|l\.)\s*(\d{1,7})/i);
		result.push({ reason: (missing ? '疑似缺图 · ' : '编译器报告溢出 · ') + line.trim().slice(0, 210),
			source: at ? { file: mainFile, line: Number(at[1]) } : undefined });
		if (result.length >= 16) break;
	}
	return result;
}
