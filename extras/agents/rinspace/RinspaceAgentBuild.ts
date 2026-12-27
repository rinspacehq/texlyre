// SPDX-License-Identifier: AGPL-3.0-or-later
import { safeLog } from './RinspaceAgentPrivacy';
import { layoutWarnings, type Alert } from './RinspaceAgentLayout';
import type { RinspaceAgentCompileResult, RinspaceAgentDiagnosticSource } from './RinspaceAgentTools';

type Issue = { file?: string; line?: number; message: string };
export type BuildReport = {
	version: string;
	mainFile: string;
	status: 'success' | 'error';
	compilerId: string;
	outputBytes?: number;
	issues: Issue[];
	layout?: Alert[];
	appeared: Issue[];
	resolved: Issue[];
};

export function diagnosis(message: string) {
	if (/undefined (reference|citation)|unknown label|未定义.{0,6}引用|unresolved reference/i.test(message)) return '核对标签定义、引用拼写和章节引入顺序。';
	if (/image|figure|graphics|\.png|\.jpg|\.svg|图片/i.test(message)) return '核对图片路径、后缀和大小写。';
	if (/package|\.sty|宏包/i.test(message)) return '核对编译环境中的包版本和依赖。';
	if (/undefined control sequence|unknown variable/i.test(message)) return '检查命令定义和引入位置。';
	if (/not found|no such file|找不到/i.test(message)) return '从配置入口核对相对路径和文件名。';
	return '查看首个报错附近的原文，再按当前入口复编。';
}

export class BuildHistory {
	last?: BuildReport;
	success?: BuildReport;
	source?: RinspaceAgentDiagnosticSource;
	preview?: RinspaceAgentCompileResult['preview'];
	dispose() { this.preview?.dispose(); this.preview = undefined; }
	constructor(private readVersion?: () => Promise<string>, private notify?: (report: BuildReport) => void) {}

	connect(version: () => Promise<string>, notify: (report: BuildReport) => void) {
		this.readVersion = version;
		this.notify = notify;
		return () => {
			this.readVersion = this.notify = undefined;
			this.dispose();
		};
	}

	async version() {
		if (!this.readVersion) throw new Error('编译会话已结束。');
		return this.readVersion();
	}

	save(result: RinspaceAgentCompileResult, version: string, issues: Issue[]) {
		const { compilerId, mainFile, outputBytes, status } = result;
		const before = this.last?.mainFile === mainFile && this.last.compilerId === compilerId ? this.last.issues : [];
		const changed = (a: Issue[], b: Issue[]) => a.filter(x => !b.some(y => x.file === y.file && x.message === y.message));
		const report = { version, mainFile, status, compilerId, outputBytes, issues, layout: layoutWarnings(safeLog(result.log), mainFile),
			appeared: changed(issues, before), resolved: changed(before, issues) };
		this.last = report;
		if (status === 'success') {
			this.dispose();
			this.success = report;
			this.preview = result.preview;
		} else result.preview?.dispose();
		const id = compilerId === 'internal:latex' ? 'latex' : compilerId === 'internal:typst' ? 'typst' :
			compilerId === 'milkdown-preview' ? 'markdown' : 'external';
		const safe = safeLog(result.log);
		this.source = { id, status, log: safe.slice(0, 16384) + (safe.length > 16384 ?
			'\n' + safe.slice(Math.max(16384, safe.length - 16384)) : ''), error: result.error ? safeLog(result.error).slice(0, 1200) : null };
		this.notify?.(report);
		return report;
	}

	async current() {
		if (!this.last) return false;
		const expected = this.last;
		const version = await this.version();
		return this.last === expected && expected.version === version;
	}
}
