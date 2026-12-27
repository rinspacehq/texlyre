// SPDX-License-Identifier: AGPL-3.0-or-later
import {useEffect,useRef,useState} from 'react';
import {fileStoreService} from '@/services/FileStoreService';
import {loadRinspaceSession} from '../../workspace/rinspace/RinspaceSession';
import {loadSynchronizedAgentBinding} from './RinspaceAgentBinding';
import type {Managed} from './RinspaceAgentChecks';
import {byteSize} from './RinspaceAgentPrompt';
import {sensitiveData} from './RinspaceAgentPrivacy';

import { availableProfiles, privateAnswerMatches, privateCatalog, type PrivateProfile } from './RinspacePrivateProfile';

export function PrivateText({ctx,project,selection}:{ctx:Managed;project:string;selection?:string}){
	const [items,set]=useState<PrivateProfile[]>([]);
	const [names,allow]=useState<string[]>([]);
	const [lock,select]=useState('');
	const [purpose,choose]=useState('check');
	const [text,edit]=useState('');
	const [answer,show]=useState('');
	const [busy,wait]=useState(false);
	const pending=useRef<AbortController|undefined>(undefined);
	const close=()=>{
		pending.current?.abort();pending.current=undefined;wait(false);edit('');show('');select('');set([]);allow([]);
	};
	useEffect(()=>()=>pending.current?.abort(),[]);
	const valid = availableProfiles(items, names, lock, purpose, text);
	const request=async(list:boolean)=>{
		if(pending.current||!list&&(!valid.length||!text.trim()||sensitiveData(text)))return;
		const job=new AbortController();pending.current=job;wait(true);show('');
		try{
			const signal=job.signal;
			const binding=await loadSynchronizedAgentBinding(ctx,project,signal);
			const session=await loadRinspaceSession(fetch,signal);
			signal.throwIfAborted();
			if(session.user.id!==ctx.identity.actorId||fileStoreService.getCurrentProjectId()!==project)throw new Error();
			const res=await fetch('/rinspace/api/editor/v1/agent/private',{signal,method:'POST',credentials:'include',redirect:'error',cache:'no-store',
				headers:{'Content-Type':'application/json','X-Rinspace-CSRF':session.csrfToken},
				body:JSON.stringify({binding,projectId:project,requestId:crypto.randomUUID(),...(list?{purpose:'catalog'}:
					{purpose,confirmed:true,names:valid.map(m=>m.name),lock,text})})});
			if(!res.ok)throw new Error();
			const value=await res.json();
			signal.throwIfAborted();
			if(fileStoreService.getCurrentProjectId()!==project||sensitiveData(value))throw new Error();
			if(list){
				if (!privateCatalog(value.items)) throw new Error();
				set(value.items);
			}else{
				if (!privateAnswerMatches(valid, lock, purpose, value)) throw new Error();
				const why=value.reason==='locked'?'手动锁定':value.reason==='capacity'?'可用范围与容量':'符合任务类型';
				show(value.model+' · '+why+'\n'+value.text);
			}
		}catch{if(!job.signal.aborted)show('私有推理不可用，已保留输入。');}
		finally{if(pending.current===job){pending.current=undefined;wait(false);}}
	};
	return <details className="lin-review lin-trials" onToggle={e=>{if(!e.currentTarget.open)close();}}>
		<summary>自有模型 · 独立文本</summary>
		<small>自有推理 · 0 善功 · 只发送下方文字，无工具和图片权限</small>
		{items.length===0?<button type="button" disabled={busy} onClick={()=>void request(true)}>读取可用模型</button>:<>
			<fieldset disabled={busy}>
				{items.map(m=><label key={m.name}><input type="checkbox" checked={names.includes(m.name)} onChange={e=>{
					allow(e.target.checked?[...names,m.name]:names.filter(n=>n!==m.name));if(lock===m.name)select('');
				}}/>{m.name} · {m.purpose==='write'?'正文':'轻量检查'} · {m.maxBytes} B</label>)}
				<select aria-label="推理用途" value={purpose} onChange={e=>choose(e.target.value)}><option value="check">轻量检查</option><option value="write">正文起草</option></select>
				<select aria-label="锁定模型" value={lock} onChange={e=>select(e.target.value)}><option value="">在已选范围内自动选择</option>
					{names.map(n=><option key={n}>{n}</option>)}
				</select>
				{selection&&<button type="button" onClick={()=>edit(selection)}>取当前选区</button>}
				<textarea rows={4} aria-label="仅发给自有模型" value={text} onChange={e=>edit(e.target.value)}/>
				<small>{byteSize(text)} B · {valid.length?'候选 '+valid.map(m=>m.name).join('、'):'无匹配项'}</small>
				<button type="button" disabled={!valid.length||!text.trim()||sensitiveData(text)} onClick={()=>void request(false)}>仅发送本次</button>
			</fieldset>
			<button type="button" onClick={close}>停用并清除</button>
		</>}
		{answer&&<pre>{answer}</pre>}
	</details>;
}
