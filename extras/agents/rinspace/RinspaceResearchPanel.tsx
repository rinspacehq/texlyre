// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import type { HostContext } from '@/workspace/contracts';
import type { Reference } from './RinspaceAgentPrompt';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';
import { lookup as queryConnector } from './RinspaceAgentConnectors';
import { acceptedResult, providers, research, relativeReference, importRaster, undoRaster,
	type SourceKey, type Research, type Evidence, type ImportReceipt } from './RinspaceAgentResearch';

export function ResearchPanel({ host, context, current, disabled, readOnly, acquire, quote, connector }: {
	connector?: boolean;
	host: Omit<RinspaceAgentToolHost, 'runId'>; context: Extract<HostContext,{mode:'managed'}>;
	current?: Reference; disabled: boolean; readOnly: boolean;
	acquire: () => (() => void) | undefined; quote: (ref: Reference) => void;
}) {
	const [kind, choose] = useState<SourceKey>('papers');
	const [term, set] = useState('');
	const [result, display] = useState<Research>();
	const [busy, wait] = useState(false);
	const [name, rename] = useState('');
	const [asset, saved] = useState<ImportReceipt>();
	const [notice, report] = useState('');
	const pending = useRef<AbortController | undefined>(undefined);
	useEffect(() => () => pending.current?.abort(), []);
	const revoke = () => {
		pending.current?.abort();
		pending.current = undefined;
		wait(false); display(undefined); set(''); rename(''); report('');
	};
	const lookup = async () => {
		if (disabled || pending.current || !term.trim()) return;
		const request = new AbortController();
		pending.current = request;
		report(''); display(undefined); wait(true);
		try {
			const value = connector && kind==='papers' ?
				await queryConnector(context, host.projectId,'crossref.lookup',term.trim(),request.signal) as Research :
				await research(context, host.projectId, kind, term.trim(), request.signal);
			if (!acceptedResult(value,kind)) throw new Error();
			if (request.signal.aborted || !host.isActive()) return;
			display(value); rename('figure-' + crypto.randomUUID().slice(0, 8));
		} catch {
			if (!request.signal.aborted) report('没有取得可核对的资料。');
		} finally {
			if (pending.current === request) { pending.current = undefined; wait(false); }
		}
	};
	const write = async (item?: Evidence) => {
		if (disabled || busy || readOnly || !host.isActive()) return;
		const release = acquire();
		if (!release) return;
		report('');
		try {
			if (item && result) {
				saved(await importRaster(host, result, item, name));
				report('图片已保存，正文未改动。');
			} else if (asset) {
				if (await undoRaster(host, asset)) { saved(undefined); report('已撤销图片导入。'); }
				else report('文件已变化、仍有引用或无法核对，保留原图。');
			}
		} catch { report('请核对文件名、同名文件和当前项目。'); }
		finally { release(); }
	};
	const reference = current && asset && relativeReference(current.path, asset.path);
	return <details className="lin-review lin-audit" onToggle={e => { if (!e.currentTarget.open) revoke(); }}>
		<summary>外部资料</summary>
		<fieldset disabled={busy || disabled}>
			<select aria-label="公开来源" value={kind} onChange={e => { revoke(); choose(e.target.value as SourceKey); }}>
				{(Object.keys(providers) as SourceKey[]).map(k => <option key={k} value={k}>{providers[k].title}</option>)}
			</select>
			<input value={term} maxLength={132} aria-label="公开查询内容" autoComplete="off" placeholder={kind === 'commons' ? 'Commons 文件名' :
				kind === 'met' ? '馆藏编号，如 437853' : kind === 'math' ? '英语词条，如 Pythagorean Theorem' : '公开关键词'}
				onChange={e => { set(e.target.value); display(undefined); report(''); }} />
			{connector && kind==='papers' && <small>crossref.lookup · 只读 · {busy?'本次查询已授权':'未授权'}</small>}
			<small>本次发往 {providers[kind].site} · {term.trim() || '未填写'}</small>
			<button type="button" disabled={!term.trim()} onClick={() => void lookup()}>仅授权本次查询</button>
		</fieldset>
		{(result || busy) && <button type="button" onClick={revoke}>{busy ? '撤销并停止' : '清除本次资料'}</button>}
		{result && <small>外部资料 · 未核实 · {new Date(result.at).toLocaleString()}</small>}
		{result?.records.map((item, i) => <section key={i}>
			<a href={item.url} target="_blank" rel="noreferrer">{item.title} ↗</a>
			<p>{item.author || '作者未提供'} · {item.location}{item.license && ' · ' + item.license}</p>
			{item.excerpt && <p>{item.excerpt}</p>}
			{item.data && <img style={{ maxWidth:'100%', maxHeight:240 }} alt={item.title} src={'data:' + item.media + ';base64,' + item.data} />}
			{!item.data && <button type="button" disabled={disabled} onClick={() => quote({ path: '外部资料 · ' + item.title, location: item.url,
				text: JSON.stringify({ author: item.author, at: result.at, location: item.location, excerpt: item.excerpt }) })}>在只读问答中核对</button>}
			{item.data && !readOnly && <>
				<input aria-label="图片文件名" value={name} maxLength={64} onChange={e => rename(e.target.value)} />
				<button type="button" disabled={disabled || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)}
					onClick={() => void write(item)}>按所示许可导入 assets</button>
			</>}
		</section>)}
		{asset && <section>
			<p>{asset.path}</p>
			{reference && <pre>{reference}</pre>}
			<button type="button" disabled={disabled || readOnly} onClick={() => void write()}>撤销上次图片导入</button>
		</section>}
		{notice && <small role="status">{notice}</small>}
	</details>;
}
