// SPDX-License-Identifier: AGPL-3.0-or-later
import {useEffect,useRef,useState} from 'react';
import type {inspectWorkspace,RinspaceAgentToolHost} from './RinspaceAgentTools';
import {sha256} from './RinspaceAgentCommitScope';
import {goToSource} from './RinspaceAgentSources';
import {sensitiveData} from './RinspaceAgentPrivacy';

type Snapshot=Awaited<ReturnType<typeof inspectWorkspace>>;
type Node={path:string;id:string;line:number;digest:string;label:string;links:string[];cycle:boolean};
type Page={version:string;nodes:Node[];formulas:Node[];incomplete:boolean};
type Note={version:string;at:number;text:string;location:Node};

export async function notebook(snapshot:Snapshot):Promise<Page>{
	const nodes:Node[]=[],formulas:Node[]=[];
	let incomplete=!!(snapshot.skipped||snapshot.unreadable);
	const files=[...snapshot.articles.values()].sort((a,b)=>a.path.localeCompare(b.path));
	for(const f of files){
		const heading=f.rows.find(r=>r.kind==='heading')??f.rows[0];
		const node={path:f.path,id:f.fileId,line:heading?.line??1,digest:f.contentSha256,
			label:(heading?.kind==='heading'?heading.text:f.path).slice(0,180),
			links:f.links,cycle:snapshot.cycles.includes(f.path)};
		nodes.push(node);
		for(const row of f.rows){
			if(!/\$|\\(?:begin\{(?:equation|align|gather)|\[|\(|frac|sum)|#equation\(/.test(row.text))continue;
			if(formulas.length===200){incomplete=true;break;}
			formulas.push({...node,line:row.line,links:[],label:row.text.slice(0,700)});
		}
	}
	nodes.sort((a,b)=>(snapshot.order.get(a.path)??Infinity)-(snapshot.order.get(b.path)??Infinity));
	const version=await sha256(JSON.stringify(nodes.map(n=>[n.path,n.digest,n.links])));
	return {nodes,formulas,version,incomplete};
}

export function Notebook({scope,host,disabled}:{scope:string;host:Omit<RinspaceAgentToolHost,'runId'>;disabled:boolean}){
	const key=scope+':notebook';
	const [page,setPage]=useState<Page>();
	const [old,setOld]=useState<Page>();
	const [focus,select]=useState<Node>();
	const [input,write]=useState('');
	const [busy,wait]=useState(false);
	const [notice,say]=useState('');
	const [notes,setNotes]=useState<Note[]>(()=>{
		try{
			const raw=JSON.parse(sessionStorage.getItem(key)??'[]');
			if(Array.isArray(raw)&&!sensitiveData(raw))return raw.filter(n=>n?.at>Date.now()-86400000&&
				typeof n.version==='string'&&typeof n.text==='string'&&typeof n.location?.path==='string'&&
				typeof n.location.id==='string'&&typeof n.location.digest==='string'&&Number.isSafeInteger(n.location.line)).slice(0,24);
		}catch{/* Invalid entries are ignored. */}
		return [];
	});
	const mounted=useRef(true);
	useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
	const persist=(list:Note[])=>{
		try{
			if(list.length)sessionStorage.setItem(key,JSON.stringify(list));else sessionStorage.removeItem(key);
			setNotes(list);
			return true;
		}catch{say('本机空间不足，记录未保存。');return false;}
	};
	const snapshot=async(action:'refresh'|'note'|'jump',target?:Node)=>{
		if(busy||disabled)return;
		wait(true);say('');
		try{
			const tools=await import('./RinspaceAgentTools');
			const value=await notebook(await tools.inspectWorkspace({...host,runId:'notebook'}));
			if(!mounted.current||!host.isActive())return;
			if(action==='refresh'){
				if(page?.version!==value.version)setOld(page);
				setPage(value);select(value.nodes[0]);return;
			}
			if(!target||value.version!==page?.version||!value.nodes.some(n=>n.path===target.path&&n.digest===target.digest)){
				say('资料已过期，请重新计算。');return;
			}
			if(action==='jump'){
				select(target);
				if(!await goToSource(host.projectId,target))say('原文已变化，请重新计算。');
			}else if(input.trim()&&!sensitiveData(input)){
				if(persist([{version:value.version,location:{...target,links:[]},text:input.trim(),at:Date.now()},...notes].slice(0,24)))write('');
			}
		}catch{say('未能核对工作区。');}finally{if(mounted.current)wait(false);}
	};
	const changed=(n:Node)=>old&&old.nodes.find(o=>o.path===n.path)?.digest!==n.digest;
	const jump=(node:Node)=><button type="button" disabled={busy||disabled} onClick={()=>void snapshot('jump',node)}>
		{node.path} · {node.line}</button>;
	return <details className="lin-review lin-trials">
		<summary>章节关系和研究记录</summary>
		<button type="button" disabled={busy||disabled} onClick={()=>void snapshot('refresh')}>{page?'重新计算':'从当前项目生成'}</button>
		{page&&<>
			<small>{page.version.slice(0,12)} · {page.nodes.length} 个文件{page.incomplete?' · 仅部分资料':''}</small>
			{page.nodes.map(n=><section key={n.path}>
				{jump(n)}{n.cycle?' · 循环引用':''}{changed(n)?' · 有变化':''}
				{n.path!==n.label&&<div>{n.label}</div>}
				{n.links.map(path=>page.nodes.find(m=>m.path===path)).map((dest,i)=>dest&&<span key={i}> → {jump(dest)}</span>)}
			</section>)}
			{old?.nodes.filter(n=>!page.nodes.some(m=>m.path===n.path)).map(n=><del key={n.path}>{n.path}</del>)}
			<details><summary>公式对照 · {page.formulas.length}</summary>
				{page.formulas.map(n=>{
					const prior=old?.formulas.find(o=>o.path===n.path&&o.line===n.line);
					return <section key={n.path+':'+n.line}>{jump(n)}
						{prior&&prior.label!==n.label&&<del>上次同一行 {prior.label}</del>}<pre>{n.label}</pre></section>;
				})}
			</details>
			{focus&&<section>记录到 {focus.path} · {focus.line}
				<textarea aria-label="研究记录" value={input} onChange={e=>write(e.target.value)} maxLength={1200}/>
				<button type="button" disabled={busy||disabled||!input.trim()||sensitiveData(input)}
					onClick={()=>void snapshot('note',focus)}>保存在本页</button>
			</section>}
		</>}
		{notes.map((n,i)=><section key={n.at}>
			{page?.version===n.version?jump(n.location):<small>{n.location.path} · 请重算后核对</small>}
			<small>{n.version.slice(0,12)} · {new Date(n.at).toLocaleString()}</small><p>{n.text}</p>
			<button type="button" onClick={()=>persist(notes.filter((_,j)=>j!==i))}>删除记录</button>
		</section>)}
		{notice&&<small role="status">{notice}</small>}
	</details>;
}
