// SPDX-License-Identifier: AGPL-3.0-or-later
import { useRef, useState } from 'react';
import type { Reference } from './RinspaceAgentPrompt';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';
import { goToSource } from './RinspaceAgentSourcesModel';
import { measure, type AuditRecord, type AuditTarget, type Finding, type Measurement, type TestSpec } from './RinspaceAgentAudit';

export function AuditPanel({ host, current, disabled, readOnly, record, save, repair, second }: {
	host: Omit<RinspaceAgentToolHost, 'runId'>; disabled: boolean; readOnly: boolean; current?: Reference;
	record?: AuditRecord; save: (record: AuditRecord) => void;
	repair: (prompt: string, ref: Reference) => void; second: (prompt: string, refs: Reference[]) => void;
}) {
	const [kind, pick] = useState<AuditTarget['kind']>('chapter');
	const [test, check] = useState<TestSpec['kind']>('references');
	const [description, describe] = useState('');
	const [busy, wait] = useState(false);
	const [notice, report] = useState('');
	const lock = useRef(false);
	const [notes, edit] = useState<Record<string, string>>({});
	const [hidden, hide] = useState<string[]>([]);
	const latest = record?.after ?? record?.before;
	const scan = async (repeat: boolean) => {
		if (lock.current || disabled) return;
		lock.current = true;
		wait(true); report('');
		try {
			const { inspectManuscript } = await import('./RinspaceAgentTools');
			const original = repeat && record ? record : undefined;
			const target = original?.before.target ?? { kind, ref: kind === 'changes' ? undefined : current };
			const spec = original?.spec ?? { kind: test, description: description.trim() };
			const result = await inspectManuscript({ ...host, runId: 'local-audit' }, target);
			const build = host.builds?.last;
			const valid = spec.kind === 'render' && await host.builds?.current();
			if (!host.isActive()) return;
			const measurement = measure(spec, result, original?.before, valid ? build : undefined);
			save(original ? { ...original, after: result, last: measurement } :
				{ spec, before: result, first: measurement });
			if (!original) { hide([]); edit({}); }
		} catch (e) { report(e instanceof Error ? e.message : '暂时无法核对。'); }
		finally { lock.current = false; wait(false); }
	};
	const issueId = (f: Finding) => JSON.stringify([f.path, f.digest, f.line, f.area, f.evidence]);
	const render = (title: string, result: Measurement) => <p>{title} · {result.status} · {result.version.slice(0, 10)}<br />{result.note}</p>;
	const blocked = busy || disabled;
	return <details className="lin-review lin-audit">
		<summary>审稿与复查{latest ? ' · ' + latest.findings.filter(f => !hidden.includes(issueId(f))).length : ''}</summary>
		<fieldset disabled={blocked}>
			<select aria-label="审稿范围" value={kind} onChange={e => pick(e.target.value as typeof kind)}>
				<option value="chapter">当前文件</option><option value="selection" disabled={!current?.text}>选区所在行</option>
				<option value="changes">Git 未提交的改动行</option>
			</select>
			<select aria-label="预设检查" value={test} onChange={e => check(e.target.value as typeof test)}>
				<option value="references">每处引用可唯一定位</option><option value="render">入口文件编译成功</option>
				<option value="manual">人工检查算例或版面</option>
			</select>
			<input value={description} maxLength={400} aria-label="验收条件" placeholder="验收条件或最小算例" onChange={e => describe(e.target.value)} />
			<button type="button" disabled={kind !== 'changes' && !current || kind === 'selection' && !current?.text ||
				test === 'manual' && !description.trim()} onClick={() => void scan(false)}>{record ? '重新记录改前状态' : '只读检查'}</button>
			{record && <button type="button" onClick={() => void scan(true)}>按原条件复查</button>}
		</fieldset>
		{busy && <small role="status">核对原文与索引…</small>}
		{notice && <p role="alert">{notice}</p>}
		{record && latest && <>
			<small>{record.spec.description} · 已读 {latest.paths.length} 个文件{latest.incomplete ? ' · 范围不完整' : ''}</small>
			{render('改前', record.first)}
			{record.last && render('复查', record.last)}
			{!latest.findings.length && <p>本地规则没有发现问题。数学论证仍需复核。</p>}
			{latest.findings.map((f, i) => {
				const key = issueId(f);
				if (hidden.includes(key)) return null;
				const note = notes[key] ?? '';
				return <section key={key + i}>
					<button type="button" onClick={() => void goToSource(host.projectId, f).catch(() => false).then(ok =>
						report(ok ? '' : '原文已变化，请复查。'))}>{f.path} · {f.line}</button>
					<p>{f.area} · {f.verified ? '已验证' : '待核实'} · {f.evidence}</p>
					<input aria-label={'批注 ' + (i + 1)} maxLength={600} placeholder="添加批注" value={note}
						onChange={e => edit({ ...notes, [key]: e.target.value })} />
					<button type="button" onClick={() => hide([...hidden, key])}>驳回</button>
					{!readOnly && f.area !== '隐私' && <button type="button" disabled={blocked} onClick={() =>
						repair('先核实审稿意见，成立时只修复对应问题。' + note, {
							path: f.path, fileId: f.id, location: '第 ' + f.line + ' 行 · ' + f.digest.slice(0, 10),
							text: f.evidence,
						})}>转为修复草稿</button>}
				</section>;
			})}
			{!!hidden.length && <button type="button" onClick={() => hide([])}>恢复驳回项</button>}
			<button type="button" disabled={blocked || !latest.paths.length || latest.findings.some(f => f.area === '隐私')}
				onClick={() => second('独立审稿。' + (latest.target.kind === 'changes' ? '用 Git 读取未提交差异。' : '只审阅所附范围。') +
					'按来源行号、论证依据、可能的反例、符号冲突和引用缺失分列，区分已验证和待核实，勿复述敏感信息。' +
					record.spec.description, latest.target.kind === 'selection' && latest.target.ref ?
					[latest.target.ref] : latest.paths.slice(0, 10).map(path => ({ path })))}>另开只读第二意见</button>
		</>}
	</details>;
}
