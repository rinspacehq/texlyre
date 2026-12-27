// SPDX-License-Identifier: AGPL-3.0-or-later
import {useEffect, useRef, useState} from 'react';
import type {HostContext} from '@/workspace/contracts';
import {sensitiveData} from './RinspaceAgentPrivacy';
import type {RinspaceAgentToolHost} from './RinspaceAgentTools';
import type {RinspaceAgentConfig} from './RinspaceAgentRuntime';
import {sha256} from './RinspaceAgentCommitScope';
import {allocate, collect, combine, projects, segments, trialGroup, type Trial, type TrialMode} from './RinspaceAgentTrials';

type Baseline={fileId:string; path:string; digest:string; location:string; text:string};
type RecordData={base:Baseline; goal:string; mode:TrialMode; rows:string[][]; results:Trial[];
	choices:number[]; total:string; state:'未合并'|'已合并'|'仅复核'; at:number};

function recover(key:string):RecordData|undefined{
	try{
		const data=JSON.parse(sessionStorage.getItem(key)??'null') as RecordData;
		if(!data||sensitiveData(data)||data.at+86400000<Date.now()||!['audit','draft'].includes(data.mode)||
			!['未合并','已合并','仅复核'].includes(data.state)||typeof data.base?.text!=='string'||
			!Array.isArray(data.results)||!data.results.every(t=>t&&typeof t.state==='string'&&
				[t.checks,t.evidence].every(v=>!v||Array.isArray(v)&&v.every(x=>typeof x==='string')))||
			typeof data.goal!=='string'||!Array.isArray(data.choices)||!Array.isArray(data.rows)||
			!data.rows.every(r=>Array.isArray(r)&&r.every(t=>typeof t==='string')))return;
		combine(data.base.text,data.rows,data.choices);
		return {...data,results:data.results.map(t=>t.state==='只读处理中'||t.state==='待开始'?{...t,state:'未完成'}:t)};
	}catch{return;}
}

export function TrialsPanel({scope,host,config,context,acquire,disabled,send,readOnly}:{
	scope:string;host:Omit<RinspaceAgentToolHost,'runId'>;config:RinspaceAgentConfig;
	context:Extract<HostContext,{mode:'managed'}>;acquire:()=>undefined|(()=>void);disabled:boolean;readOnly:boolean;
	send:(text:string)=>void;
}){
	const key=scope+':trial';
	const [data,save]=useState(()=>recover(key));
	const [notice,report]=useState('');
	const [confirm,ask]=useState(false);
	const [busy,wait]=useState(false);
	const [running,setRunning]=useState(false);
	const [stale,flag]=useState(false);
	const [mode,setMode]=useState<TrialMode>('draft');
	const [status,persist]=useState('');
	const job=useRef<AbortController|undefined>(undefined);
	const alive=useRef(true);
	useEffect(()=>{alive.current=true;return()=>{alive.current=false;job.current?.abort();};},[]);
	useEffect(()=>{
		let live=true;
		queueMicrotask(()=>{
			if(!live)return;
			try{
				if(data && !sensitiveData(data)){sessionStorage.setItem(key,JSON.stringify(data));persist('本页可恢复 · 24 小时');}
				else{sessionStorage.removeItem(key);persist(data?'仅保留在内存':'');}
			}catch{persist('保存失败，关闭前请保留草稿。');}
		});
		return ()=>{live=false;};
	},[data,key]);
	if(readOnly)return null;
	const take=async()=>{
		const {inlineTarget}=await import('./RinspaceAgentInline');
		const target=await inlineTarget(host.projectId);
		if(!target.text.trim()||segments(target.text).lines.length>16||sensitiveData(target.text))
			throw new Error('请选择最多 16 段不含凭据的正文。');
		const digest=await sha256(target.source);
		if(!target.valid())throw new Error('请重新选择原文。');
		const {fileId,path,location,text}=target;
		return {base:{fileId,path,location,text,digest},target};
	};
	const prepare=async()=>{
		if(busy||disabled||data)return;
		report('');wait(true);
		try{
			const {base}=await take();
			const lines=segments(base.text).lines;
			if(alive.current)save({base,goal:'',mode,rows:mode==='draft'?[[...lines],[...lines]]:[],
				choices:lines.map(()=>-1),total:'',state:mode==='draft'?'未合并':'仅复核',at:Date.now(),results:[]});
		}catch(e){report(e instanceof Error?e.message:'未取得选区。');}
		finally{if(alive.current)wait(false);}
	};
	const primary=async()=>{
		if(!data)throw new Error();
		const {target,base}=await take();
		if(JSON.stringify(data.base)!==JSON.stringify(base)){
			flag(true);throw new Error('主稿或选区已变化，保留两份草稿。请核对原文。');
		}
		return target;
	};
	const total=Number(data?.total);
	const names=projects[data?.mode??mode];
	let limits:number[]|undefined;
	try{limits=allocate(total,names.length,config.maxGoodness);}catch{/* no valid budget yet */}
	const start=async()=>{
		if(!data||busy||job.current||disabled||!limits||data.results.length||!data.goal.trim()||sensitiveData(data))return;
		const release=acquire();if(!release)return;
		const action=new AbortController();job.current=action;setRunning(true);wait(true);report('');
		try{
			await primary();
			if(!alive.current||action.signal.aborted)return;
			save({...data,results:names.map(()=>({state:'待开始'}))});
			await trialGroup({host,config,context,mode:data.mode,total,goal:data.goal,from:data.base,signal:action.signal,
				progress:(index,result)=>{
					if(!alive.current)return;
					save(old=>{
						if(!old)return;
						const results=[...old.results],rows=[...old.rows];
						results[index]=result;
						if(result.paragraphs)rows[index]=result.paragraphs;
						return {...old,results,rows};
					});
				}});
			if(alive.current)report(action.signal.aborted?'已停止，按已发生的用量结算。':'可核对各项依据和独立账单。');
		}catch{if(alive.current)report('无法运行，请核对选区、预算和输入内容。');}
		finally{job.current=undefined;release();if(alive.current){wait(false);setRunning(false);}}
	};
	let final:string|undefined;
	if(data)try{final=combine(data.base.text,data.rows,data.choices);}catch{/* invalid paragraph */}
	const merge=async()=>{
		if(!data||busy||disabled||!final||final===data.base.text)return;
		const release=acquire();if(!release)return;
		wait(true);report('');
		try{
			const target=await primary();
			const {applyInlineEdit}=await import('./RinspaceAgentTools');
			if(!target.valid()||!alive.current)throw new Error();
			await applyInlineEdit({...host,runId:'trial-'+crypto.randomUUID()},target,true,final);
			save({...data,state:'已合并'});report('格式和版本已核对，已写入所选段落。请在差异中复核。');
		}catch{report('主稿、选区或格式未通过校验。草稿已保留，请核对。');}
		finally{wait(false);release();}
	};
	const summary=collect(data?.results??[]);
	const modified=data?.rows.some(r=>r.some((v,i)=>v!==segments(data.base.text).lines[i]));
	return <details className="lin-review lin-trials">
		<summary>并行试写和独立复核{data?' · '+data.state:''}</summary>
		{!data?<><select aria-label="分工方式" value={mode} onChange={e=>setMode(e.target.value as TrialMode)}>
			<option value="draft">两版试写</option><option value="audit">三项复核</option></select>
			<button type="button" disabled={busy||disabled} onClick={()=>void prepare()}>以选区为原稿</button></>:<>
			<div>{data.base.path} · {data.base.location} · {data.base.digest.slice(0,10)} · {status}</div>
			{data.state!=='已合并' && !data.results.length && !modified && config.capabilities?.canLimit && config.toolScopes &&
				<fieldset disabled={busy||disabled}>
					<input aria-label="共同目标" placeholder="共同目标" maxLength={600} value={data.goal} onChange={e=>save({...data,goal:e.target.value})}/>
					<label>总上限（善功）<input inputMode="numeric" placeholder={names.length+' 至 '+config.maxGoodness}
						value={data.total} onChange={e=>save({...data,total:e.target.value})}/></label>
					{limits && <div>{names.map((name,i)=>name+' '+limits![i]).join(' · ')} · 合计不超过 {total}</div>}
					<button type="button" disabled={!limits||!data.goal.trim()||sensitiveData(data)} onClick={()=>void start()}>分配预算并开始只读任务</button>
				</fieldset>}
			{busy && running && <button type="button" onClick={()=>job.current?.abort()}>停止所有子任务</button>}
			{data.results.map((r,i)=><details key={i}><summary>{names[i]} · {r.state} · {r.charged===undefined?'待核账':r.charged+' 善功'}</summary>
				{r.checks?.map((line,j)=><p key={j}>{line}</p>)}
				{r.evidence?.map((line,j)=><small key={j}>{line}</small>)}
				{!r.checks&&r.response&&<pre>{r.response}</pre>}
			</details>)}
			{summary.differences.map(line=><p key={line}>结论有差异 · {line}</p>)}
			{summary.evidence.length>0 && <p>依据 · {summary.evidence.join('、')}</p>}
			{data.results.length>0 && !busy && <button type="button" disabled={disabled} onClick={()=>send(JSON.stringify({
				goal:data.goal,path:data.base.path,version:data.base.digest,...summary,checks:data.results.map(r=>r.checks??r.state)
			}))}>交给主任务核对</button>}
			{segments(data.base.text).lines.map((line,i)=><section key={i}>
				<small>原稿 · 第 {i+1} 段</small><pre>{line}</pre>
				{data.rows.map((row,j)=><label key={j}>{names[j]} · {row[i]===line?'无变化':'已改'}
					<textarea value={row[i]} maxLength={24000} readOnly={busy||data.state==='已合并'} rows={3} onChange={e=>{
						const rows=data.rows.map(r=>[...r]);rows[j][i]=e.target.value;save({...data,rows});ask(false);
					}}/></label>)}
				{data.mode==='draft' && <select aria-label={'采用第'+(i+1)+'段'} disabled={busy||data.state==='已合并'}
					value={data.choices[i]} onChange={e=>{const choices=[...data.choices];choices[i]=Number(e.target.value);save({...data,choices});}}>
					<option value="-1">原稿</option><option value="0">简明表达</option><option value="1">补足推导</option>
				</select>}
			</section>)}
			{data.mode==='draft'&&modified&&data.state==='未合并'&&<>
				<details><summary>组合预览</summary><pre>{final??'请检查段落和凭据。'}</pre></details>
				<button type="button" disabled={!final||final===data.base.text||busy||disabled||stale} onClick={()=>void merge()}>核对并合入所选段落</button>
			</>}
			<button type="button" disabled={busy} onClick={()=>{
				if(!confirm&&(modified||data.results.length)){ask(true);return;}
				save(undefined);ask(false);flag(false);report('已清除试写记录。');
			}}>{confirm?'确认清除未采用内容':'清理草稿'}</button>
			{confirm&&<button type="button" onClick={()=>ask(false)}>保留</button>}
		</>}
		{notice&&<small role="status">{notice}</small>}
	</details>;
}
