// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { applies, describeRole, expand, migrateKit, parameters, parseKit, pathRules, type Kit, type WritingKits } from './RinspaceAgentKits';
import type { AgentPreferences } from './RinspaceAgentPreferencesModel';
import { sha256 } from './RinspaceAgentCommitScope';

function matchedRules(text:string, path:string, preferences: AgentPreferences) {
	try {
		const { conflicts, items } = pathRules(text,path);
		const { refs, conflicts: overlaps } = preferences.resolve(items.map(({pattern,key,value}) => ({
			path:'路径规范 · ' + pattern, text:key + ' = ' + value,
		})));
		return <>{[...conflicts,...overlaps].map((line,i) => <div key={i}>{line}</div>)}
			{refs.map(ref => <p key={ref.path}>{ref.path} · {ref.text}</p>)}</>;
	} catch { return <small>每行填写路径和一项约定。</small>; }
}

export function KitPanel({ kits, preferences, path, model, supported, writable, busy, choose }: {
	kits: WritingKits; preferences: AgentPreferences; path:string; model:string; supported:boolean;
	writable:boolean; busy:boolean; choose:(kit?:Kit, text?:string) => void;
}) {
	const [open,openSection] = useState(false);
	const [id,pick] = useState('proofread');
	const [values,edit] = useState<Record<string,string>>({});
	const [rules,setRules] = useState(kits.rules);
	const [input,setInput] = useState('');
	const [plain,setPlain] = useState(false);
	const [preview,show] = useState<{kit:Kit; hash:string}>();
	const [notice,say] = useState('');
	const [,update] = useState(0);
	const selected = kits.editions.find(e => e.kit.id===id) ?? kits.editions[0];
	const { kit, enabled, origin, previous } = selected;
	const prior = kits.editions.find(e => e.kit.id===preview?.kit.id);
	const fields = { 范围:path, 字数:'200', ...values } as Record<string,string>;
	const text = expand(kit,fields);
	const matches = applies(kit.scope,path);
	const sync = (run:()=>void, ok='') => {
		try { run(); update(i=>i+1); say(ok); }
		catch (e) { say(e instanceof Error ? e.message : '无法保存。'); }
	};
	const change = (op:'remove'|'toggle'|'revert') => sync(()=>{
		kits.change(kit.id,op);
		// Preserve the selected scope until the user explicitly exits it.
		if (op==='remove') pick('proofread');
	});
	const candidate = async () => {
		try {
			const value = plain ? migrateKit('本机指令',input) : parseKit(input);
			const hash = await sha256(JSON.stringify(value));
			show({kit:value,hash}); say('');
		} catch(e) { show(undefined); say(e instanceof SyntaxError ? '无法解析 JSON。' : e instanceof Error ? e.message : '无法导入。'); }
	};
	return <details className="lin-kits" onToggle={e=>openSection(e.currentTarget.open)}>
		<summary>写作技能和路径规范</summary>
		{open && <>
		<select aria-label="写作技能" value={kit.id} onChange={e=>{pick(e.target.value); edit({}); say('');}}>
			{kits.editions.map(e=><option key={e.kit.id} value={e.kit.id}>{e.kit.name}{e.enabled?'':' · 已停用'}</option>)}
		</select>
		<div>{kit.summary}</div>
		<small>{origin} · {kit.id} v{kit.version} · {kit.scope}</small>
		<div>{describeRole(kit)} · {model}</div>
		{parameters(kit).map(field=><label key={field}>{field}
			<input maxLength={200} value={fields[field]??''} onChange={e=>edit({...values,[field]:e.target.value})}/></label>)}
		<blockquote>{text}</blockquote>
		<details><summary>查看附加约定</summary>{kit.detail}</details>
		{!matches && <small>不适用于当前文件。</small>}
		{!supported && <small>当前服务只支持预览。</small>}
		<button type="button" disabled={!supported || busy || !enabled || !matches ||
			kit.role==='author' && !writable || text.includes('{{')} onClick={()=>sync(()=>choose(kit,text))}>填入草稿</button>
		<button type="button" disabled={busy && !enabled} onClick={()=>change('toggle')}>{enabled?'停用技能':'启用技能'}</button>
		{previous && <button type="button" disabled={busy} onClick={()=>change('revert')}>切换到 v{previous.version} 并停用</button>}
		{origin!=='内置' && <button type="button" disabled={busy} onClick={()=>change('remove')}>移除技能</button>}
		<details>
			<summary>路径规范 · {path}</summary>
			<small>当前指令优先，其次为会话、路径、作品、个人。同一路径以后行为准。</small>
			<textarea aria-label="路径规范" rows={4} value={rules} onChange={e=>setRules(e.target.value)}
				placeholder="chapters/**/*.md 记号=用 ℝ 表示实数集"/>
			{matchedRules(rules,path,preferences)}
			<button type="button" onClick={()=>sync(()=>kits.configure(rules),'已保存，下条指令生效。')}>保存规范</button>
		</details>
		<details>
			<summary>从本机导入</summary>
			<label><input type="checkbox" checked={plain} onChange={e=>{setPlain(e.target.checked);show(undefined);}}/>迁入纯文本指令</label>
			<textarea aria-label="本机指令或技能包" rows={4} value={input} onChange={e=>{setInput(e.target.value);show(undefined);}}
				placeholder={plain?'每个引理单独列出依据':JSON.stringify({...kit,id:'my-kit'})}/>
			<button type="button" onClick={()=>void candidate()}>预览导入</button>
			{preview && <>
				<small>本机文件 · SHA-256 {preview.hash} · 来源未经签名</small>
				{prior && <div>原版本 <pre>{JSON.stringify(prior.kit,null,2)}</pre></div>}
				<div>{describeRole(preview.kit)} <pre>{JSON.stringify(preview.kit,null,2)}</pre></div>
				<button type="button" disabled={busy} onClick={()=>sync(()=>{
					kits.install(preview.kit);
					pick(preview.kit.id); show(undefined); setInput(''); edit({});
				},'已安装，尚未启用。')}>安装为停用</button>
			</>}
		</details>
		{notice && <small role="status">{notice}</small>}
		</>}
	</details>;
}


export function KitHandoff({ text, path, base, model, open }: {
	text:string; path:string; base?:string; model:string;
	open:(data:Pick<import('./RinspaceAgentArchive').Fork,'prompt'|'refs'|'target'>)=>void;
}) {
	const [selected,toggle] = useState<number[]>([]);
	const [goal,setGoal] = useState('');
	const parts = text.split(/\n+/).map(t=>t.trim()).filter(Boolean).slice(0,64);
	return <details className="lin-review">
		<summary>把选中的意见交给编辑</summary>
		<p>{model} · 可读项目、编译，只改 {path} · {base?.slice(0,12) ?? '当前工作区'}</p>
		{parts.map((line,i)=><label key={i}><input type="checkbox" checked={selected.includes(i)}
			onChange={e=>toggle(e.target.checked ? [...selected,i] : selected.filter(n=>n!==i))}/>{line}</label>)}
		<input aria-label="交接目标" maxLength={500} value={goal} onChange={e=>setGoal(e.target.value)} placeholder="待解决的问题"/>
		<button type="button" disabled={!selected.length || !goal.trim()} onClick={()=>open({
			target:path, prompt:'只处理选中的审稿意见。先对照当前原文核实，保留未解决项。目标为' + goal.trim(),
			refs:[{path, location:'审稿意见 · ' + (base??'本机'), text:parts.filter((_,i)=>selected.includes(i)).join('\n')}],
		})}>在独立草稿中查看</button>
		<button type="button" onClick={()=>{toggle([]);setGoal('');}}>取消交接</button>
	</details>;
}
