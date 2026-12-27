// SPDX-License-Identifier: AGPL-3.0-or-later
import { addedChapters, chapterNumbers, validateAuthorEdit } from '@extras/agents/rinspace/RinspaceAgentAuthoring';
import { BuildHistory, diagnosis } from '@extras/agents/rinspace/RinspaceAgentBuild';

const catalog = '- 章/基础.md\n  - 章/例题.md';
const files = new Set(['/main.md', '/章/基础.md', '/章/例题.md', '/src/书.tex', '/src/书.typ']);
function validate(owner: string, entry = 'main.md') {
	return (path: string, before: string, after: string) =>
		validateAuthorEdit({ owner, entry, repository: '123', catalog, files }, path, before, after);
}

test.each(['a', 'b'])('validates three supported manifests using the bound %s coordinate', owner => {
	for (const [format, entry] of [['markdown', 'main.md'], ['latex', 'src/书.tex'], ['typst', 'src/书.typ']]) {
		const yaml = 'status: draft\nentry: ' + entry + '\nbuild:\n  format: ' + format;
		const edit = (suffix: string) => validate(owner, entry)('rinspace.yaml', yaml, yaml + '\n' + suffix);
		expect(() => edit('title: 测试\ntags: [数学]')).not.toThrow();
		for (const field of ['metadata: {rinspacePostId: 123}', 'postId: 333', 'sourceVisibility: private', 'type: book']) {
			expect(() => edit(field)).toThrow(/不能更改/);
		}
		expect(() => validate(owner)('rinspace.yaml', yaml, yaml.replace('draft', 'published'))).toThrow(/发布状态/);
		expect(() => validate(owner)('rinspace.yaml', yaml, yaml.replace(entry, 'missing.tex'))).toThrow();
	}
});

test('checks only actual article headings and preserves unchanged historical content', () => {
	const edit = (text: string) => validate('a')('main.md', '# 旧标题', text);
	expect(() => edit('# 旧标题\n## 节\n### 小节\n~~~md\n# 围栏内\n~~~')).not.toThrow();
	expect(() => edit('# 新标题')).toThrow(/二、三级/);
	expect(() => edit('#### 多一层')).toThrow(/第 1 行/);
	expect(() => edit('# 旧标题\n# 旧标题')).toThrow();
});

test('checks a titleless nested catalog and legacy catalog, allowing H1 at chapter start', () => {
	const edit = validate('b');
	expect(() => edit('main.md', '', catalog)).not.toThrow();
	expect(() => edit('main.md', '# 旧书名', '# 旧书名\n' + catalog)).not.toThrow();
	expect(() => edit('main.md', '', '# 新书名\n' + catalog)).toThrow(/书名/);
	expect(() => edit('main.md', '', catalog + '\n- 不存在.md')).toThrow(/Missing/);
	expect(() => edit('main.md', '', catalog + '\n- 章/基础.md')).toThrow(/Repeated/);
	expect(() => edit('章/例题.md', '', '\r\n# 例题\n## 第 1 题')).not.toThrow();
	expect(() => edit('章/例题.md', '', '正文\n# 例题')).toThrow(/章名/);
});

test('tracks build identity, current source, changed errors and the last successful version separately', async () => {
	let version = 'one';
	const builds = new BuildHistory(async () => version);
	const compile = { mainFile: 'src/书.tex', compilerId: 'internal:latex', log: 'x'.repeat(90000), error: null };
	expect(await builds.current()).toBe(false);
	builds.save({ ...compile, status: 'success' }, version, []);
	expect(await builds.current()).toBe(true);
	version = 'two';
	expect(await builds.current()).toBe(false);
	const missing = { file: '章/基础.tex', line: 8, message: 'Package xx.sty not found' };
	const image = { ...missing, message: 'figure.png not found' };
	const label = { ...missing, message: 'undefined reference: eq:2' };
	builds.save({ ...compile, status: 'error' }, version, [missing, image]);
	const report = builds.save({ ...compile, status: 'error' }, 'three', [label, { ...image, line: 9 }]);
	expect(report.appeared).toEqual([label]);
	expect(report.resolved).toEqual([missing]);
	expect(builds.success?.version).toBe('one');
	expect(builds.source?.log.length).toBeLessThan(33000);
	expect(diagnosis(missing.message)).toMatch(/包/);
	expect(diagnosis(image.message)).toMatch(/图片/);
	expect(diagnosis(label.message)).toMatch(/标签/);
});


test('checks newly referenced chapters and repaired catalogs but not unchanged historic headings',()=>{
	expect(addedChapters('- 章/基础.md',catalog)).toEqual(['章/例题.md']);
	expect(addedChapters('',catalog)).toEqual(['章/基础.md','章/例题.md']);
	expect(addedChapters(catalog,'- 章/例题.md\n- 章/基础.md')).toEqual([]);
	expect(()=>validate('b')('章/例题.md','','# 例题\n# 第二个标题')).toThrow(/第 2 行/);
});

test('derives current top-level and subchapter numbers without trusting filenames',()=>{
	const order=chapterNumbers('- z.md\n  - c.md\n    - d.md\n  - b.md\n- a.md\n  - e.md');
	expect([...order.values()]).toEqual(['1','1.1','1.1.1','1.2','2','2.1']);
	expect(order.get('a.md')).toBe('2');
	expect(chapterNumbers('- a.md\n- a.md').size).toBe(0);
	expect(chapterNumbers('- a.md\n- z.md').get('a.md')).toBe('1');
});
