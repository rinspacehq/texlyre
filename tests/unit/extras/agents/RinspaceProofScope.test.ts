// SPDX-License-Identifier: AGPL-3.0-or-later
import { bareTitle, proofRepair, changedStatement } from '@extras/agents/rinspace/RinspaceProofScope';

test('a new target overrides proof repair, a constraint retains it', () => {
	expect(proofRepair('请补全引理中的证明，保持排版。')).toBe(true);
	expect(proofRepair('修复第二章的证明。保留公式。')).toBe(true);
	expect(proofRepair('Edit the proof.')).toBe(true);
	expect(proofRepair('保持原来的格式', true)).toBe(true);
	expect(proofRepair('请修改命题和证明。')).toBe(false);
	expect(proofRepair('改写题设，再修正证明。')).toBe(false);
	expect(proofRepair('请保持公式，修改证明。')).toBe(true);
	expect(proofRepair('只改第二章，保留章首标题和公式', true)).toBe(true);
	expect(proofRepair('也修改定理的表述', true)).toBe(false);
	expect(proofRepair('只改标题', true)).toBe(false);
	expect(proofRepair('把这段改成英文', true)).toBe(false);
	expect(proofRepair('Give a summary of the proof')).toBe(false);
});

test('protects a separate claim, preserving edits to the proof and unmarked prose', () => {
	const doc = '## 标题\n证明 $a=b$。\n证明：略。';
	expect(changedStatement(doc, '## 标题\n命题：$a=b$。\n证明：由定义。')).toEqual({statement:2,proof:3});
	expect(changedStatement(doc, doc.replace('略', '由定义'))).toBeUndefined();
	expect(changedStatement('说明\n证明：略。', '引言\n证明：由定义。')).toBeUndefined();
	expect(changedStatement('Prove that A.\nProof: B', 'Proof: B')).toEqual({statement:1,proof:2});
	expect(changedStatement('\\end{theorem}\n\\begin{proof}\nB', '\\begin{proof}\nB')).toEqual({statement:1,proof:2});
});

test('only recognises bare singular title requests, not a scope or a quotation in a search', () => {
	expect(bareTitle('请补全「求和定理」的证明。')).toBe('求和定理');
	expect(bareTitle('Rewrite the proof of "Commutativity".')).toBe('Commutativity');
	for (const input of ['补全第二章「求和定理」的证明', '两个「引理」都改', '只改选区中的“引理”', '先搜索「注记」再继续。',
		'改完「大纲」和「附录」', '请修改当前文件的「例题」', '请修改「例题」，只改甲章']) {
		expect(bareTitle(input)).toBeUndefined();
	}
});
