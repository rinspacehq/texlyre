// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AgentMode } from './RinspaceAgentRuntime';
export type AgentAction = { id: string; title: string; mode: AgentMode; prompt: string };
export function availableActions(source: { entry: string; book: boolean } | undefined,
	selection: string | undefined, diagnostics: boolean, readOnly: boolean) {
	const items: AgentAction[] = [];
	const add = (id: string, title: string, mode: AgentMode, prompt: string) => {
		if (!readOnly || mode !== 'edit') items.push({ id, title, mode, prompt });
	};
	const target = selection ? '选区' : source?.book ? '当前章节' : '文章';
	if (diagnostics) add('fix', '修复编译错误', 'edit', '按当前入口重新编译，先修首个错误。复编后列出已解决和遗留的问题。');
	if (selection) {
		add('explain', '解释选区', 'ask', '逐步解释选区中的符号、假设和推理依据。');
		if (/^[\p{L}\p{N}_.:-]{1,160}$/u.test(selection)) add('rename', '批量改名', 'edit', '');
		add('rewrite', '润色选区', 'edit', '只润色选区，保留数学公式、引用和原意，列出修改。');
		if (/!\[[^\]]*\]\([^)]+\)|\\includegraphics|#image\(/.test(selection))
			add('alt', '起草图片替代文字', 'ask', '根据选区的图注和相邻正文起草替代文字。标出无法从文字确认的部分，不推测图中细节。');
	}
	if (source?.book) add('chapters', '核对目录和章序', 'ask', '从配置入口核对目录、章序和交叉引用。列出缺失和重复项。');
	add('review', '审阅' + target, 'ask', '审阅' + target + '的证明、符号、引文和假设。按源文件行号列证据与待核实处，不改动文件。');
	add('plan', '制定修改计划', 'plan', '检查' + target + '，为论证和结构的改进列出计划与验收条件。');
	add('references', '核对引用', 'ask', '检查' + target + '中的标签与文献引用，列出缺失定义和歧义。');
	if (source && !/\.md$/i.test(source.entry)) add('compile', '编译并定位首个问题', 'edit', '按当前配置入口编译，说明首个问题的位置和修复方案，暂不改动源码。');
	return items;
}
