// SPDX-License-Identifier: AGPL-3.0-or-later
export type Change = { path: string; type: string; additions: number; deletions: number };
export function suggestMessage(changes: Change[]) {
	const verbs = new Set(changes.map(c => c.type === 'added' ? '新增' : c.type === 'deleted' ? '删除' : '修订'));
	const title = (verbs.size === 1 ? [...verbs][0] : '更新') + ' ' +
		changes.map(c => c.path).slice(0, 2).join('、') + (changes.length > 2 ? ' 等 ' + changes.length + ' 个文件' : '');
	const lines = changes.map(c => c.path + ' +' + c.additions + ' −' + c.deletions);
	return { title: title.slice(0, 180), summary: lines.join('\n'), errata: '勘误范围\n' + lines.map(line => '• ' + line).join('\n') };
}
