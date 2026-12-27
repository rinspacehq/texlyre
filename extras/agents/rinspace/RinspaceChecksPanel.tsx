// SPDX-License-Identifier: AGPL-3.0-or-later
import {useEffect,useEffectEvent,useRef,useState} from 'react';
import type {WorkspaceBinding} from '@/workspace/contracts';
import {loadSynchronizedAgentBinding} from './RinspaceAgentBinding';
import {checkRequest,operations,parsePlan,states,type Action,type Check,type Managed,type Plan} from './RinspaceAgentChecks';

const format=(t:number,zone:string)=>new Date(t*1000).toLocaleString(undefined,{timeZone:zone});
const reasons:Record<string,string>={created:'已创建',claimed:'开始检查',completed:'检查完成',revoked:'权限或版本变化',
	paused:'已暂停',unavailable:'环境不可用',expired:'审批过期',interrupted:'执行中断',approved:'已批准',
	rejected:'已拒绝',scheduled:'时间已调整',cancelled:'已终止'};
const issues:Record<string,string>={broken:'相对链接不可用',missing:'引用缺失',ambiguous:'标记重复',invalid:'链接格式有误',compile:'编译失败'};
const local=(seconds:number)=>{
	const d=new Date(seconds*1000);
	return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
type Preview={plan:Plan;binding:WorkspaceBinding;id:ReturnType<typeof crypto.randomUUID>;item?:Check};
export function ChecksPanel({ctx,project,compiler,entry}:{
	ctx:Managed;project:string;compiler:boolean;entry?:string;
}){
	const [items,replace]=useState<Check[]>([]);
	const [notice,say]=useState('');
	const [when,at]=useState('');
	const [interval,every]=useState(0);
	const [kind,choose]=useState<Plan['kind']>('references');
	const [approval,requireReview]=useState(false);
	const [preview,show]=useState<Preview>();
	const [raw,edit]=useState('');
	const [open,setOpen]=useState(false);
	const [busy,wait]=useState(false);
	const pending=useRef<AbortController|undefined>(undefined);
	const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
	const aborted=()=>{pending.current?.abort();pending.current=undefined;wait(false);};
	const run=async(action:Action|'preview'|'history',item?:Check)=>{
		if(pending.current)return;
		const req=new AbortController();
		pending.current=req;wait(true);
		const timer=setTimeout(()=>req.abort(),15000);
		try{
			if(action==='preview'){
				const binding=await loadSynchronizedAgentBinding(ctx,project,req.signal);
				const start=when?Math.floor(new Date(when).getTime()/1000):Math.floor(Date.now()/1000);
				const plan=parsePlan(JSON.stringify({
					...(item?.plan??{kind,entry:kind==='compile'?entry:undefined,cap:0,approval}),interval,start,zone,
				}));
				if(start<Date.now()/1000-60||start>Date.now()/1000+28*86400)throw new Error();
				show({binding,plan,id:crypto.randomUUID(),item});say('');return;
			}
			const response=await checkRequest(ctx,project,req.signal,action==='history'?'read':action,
				action==='history'&&item?{...item,events:[],revision:0}:item,preview?.plan,
				action==='create'||action==='schedule'?preview?.binding:undefined,action==='create'?preview?.id:undefined);
			if(req.signal.aborted)return;
			if(action==='list')replace(response);
			else{
				replace(old=>[...response,...old.filter(t=>t.id!==(item?.id??response[0]?.id))]);
				if(action!=='read'&&action!=='history')show(undefined);
				say(action==='remove'?'已移除报告和安排。':'已核对服务端状态。');
			}
		}catch{
			if(pending.current===req)say('无法核对，请刷新任务并检查分支、权限和时间。');
		}finally{
			clearTimeout(timer);
			if(pending.current===req){pending.current=undefined;wait(false);}
		}
	};
	const [now,tick]=useState(Date.now);
	const refresh=useEffectEvent(()=>{tick(Date.now());void run('list');});
	useEffect(()=>()=>pending.current?.abort(),[]);
	useEffect(()=>{
		if(!open)return;
		const timer=setInterval(()=>{
			if(!document.hidden&&items.some(t=>['leased','queued','approval'].includes(t.state)))refresh();
		},30000);
		return ()=>clearInterval(timer);
	},[open,items]);
	const importPlan=()=>{
		try{
			const plan=parsePlan(raw);
			if(plan.kind==='compile'&&(!compiler||plan.entry!==entry))throw new Error();
			choose(plan.kind);at(local(plan.start));every(plan.interval);requireReview(plan.approval);
			show(undefined);say('已填入本机时间，尚未创建。');
		}catch{say('计划格式或当前项目入口不匹配。');}
	};
	return <details className="lin-review lin-trials" onToggle={e=>{
		const expanded=e.currentTarget.open;
		setOpen(expanded);
		if(expanded){tick(Date.now());void run('list');}
		else aborted();
	}}>
		<summary>后台检查 · {items.length}</summary>
		{open&&<>
			<p>远端已推送版本 · 只读 · 不上传本机草稿 · 每次 0 善功</p>
			<fieldset disabled={busy}>
				<select aria-label="检查类型" value={kind} onChange={e=>{choose(e.target.value as Plan['kind']);show(undefined);}}>
					<option value="references">引用检查</option><option value="links">相对链接检查</option>
					{compiler&&entry&&/\.(tex|typ)$/.test(entry)&&<option value="compile">隔离编译</option>}
				</select>
				<label>执行时间 · {zone} · 留空立即执行
					<input type="datetime-local" value={when} onChange={e=>{at(e.target.value);show(undefined);}}/>
				</label>
				<select aria-label="执行间隔" value={interval} onChange={e=>{every(Number(e.target.value));show(undefined);}}>
					<option value="0">仅一次</option><option value="86400">每 24 小时</option><option value="604800">每 7 天</option>
				</select>
				<label><input type="checkbox" checked={approval} onChange={e=>{requireReview(e.target.checked);show(undefined);}}/>先在任一设备审批本次计划</label>
				<button type="button" onClick={()=>void run('preview')}>预览检查</button>
				<button type="button" onClick={()=>void run('list')}>刷新任务</button>
				{preview && <section>
					<p>{operations[preview.plan.kind]} · {preview.plan.entry} · {preview.binding.repositoryFullName} · {preview.binding.ref}</p>
					<code>{preview.binding.baseCommit}</code>
					<p>{format(preview.plan.start,preview.plan.zone)} · {preview.plan.interval?preview.plan.interval/3600+' 小时间隔':'一次'}
						{preview.plan.approval?' · 需批准':' · 直接执行'}</p>
					<button type="button" onClick={()=>void run(preview.item?'schedule':'create',preview.item)}>
						{preview.item?'确认改期':'授权并创建'}</button>
					<button type="button" onClick={()=>show(undefined)}>放弃</button>
				</section>}
				<details><summary>导入或导出计划</summary>
					<textarea rows={4} aria-label="计划 JSON" value={raw} onChange={e=>edit(e.target.value)}/>
					<button type="button" onClick={importPlan}>导入到表单</button>
				</details>
			</fieldset>
			{notice&&<small role="status">{notice}</small>}
			{items.map(t=><details key={t.id}>
				<summary>{operations[t.plan.kind]} · {states[t.state]} · {t.commit.slice(0,10)}</summary>
				<small>{t.executor} · {t.plan.entry} · 版本 {t.revision}</small>
				<p>{ctx.binding.repositoryFullName} · {t.commit}</p>
				<p>{format(t.next??t.plan.start,t.plan.zone)} · {t.plan.zone} · {t.plan.interval?t.plan.interval/3600+' 小时间隔':'一次'} · 保存到 {format(t.expires,zone)}</p>
				{t.result && <section>
					<p>{t.result.files} 个文件 · {t.result.count} 处疑点 {t.previous&&' · 上次 '+t.previous.count+' 处'}</p>
					<small>输入 {t.result.source}</small>{t.result.artifact&&<p>PDF 摘要 {t.result.artifact}</p>}
					{t.result.findings?.map((d,i)=><div key={i}>{d.file} {d.line||''} · {issues[d.code]??'待核对'}</div>)}
				</section>}
				<fieldset disabled={busy}>
					{t.state==='approval'&&t.deadline&&<>
						<p>批准上述只读计划 · {format(t.deadline,zone)} 失效</p>
						<button type="button" disabled={t.deadline*1000<=now} onClick={()=>void run('approve',t)}>批准本次计划</button>
						<button type="button" onClick={()=>void run('reject',t)}>拒绝</button>
					</>}
					{['queued','approval','leased'].includes(t.state)&&<button type="button" onClick={()=>void run('pause',t)}>暂停检查</button>}
					{['queued','approval','paused'].includes(t.state)&&<button type="button" onClick={()=>void run('preview',t)}>按表单时间预览改期</button>}
					{!['done','cancelled'].includes(t.state)?<button type="button" onClick={()=>void run('cancel',t)}>终止检查</button>:
						<button type="button" onClick={()=>void run('remove',t)}>删除报告</button>}
					<button type="button" onClick={()=>{edit(JSON.stringify(t.plan,null,2));say('计划已填入导入或导出区域。');}}>导出计划</button>
					<button type="button" onClick={()=>void run('history',t)}>完整历史</button>
					<button type="button" onClick={()=>void run('read',t)}>接续事件</button>
				</fieldset>
				{t.events.map(e=><div key={e.seq}>#{e.seq} · {format(e.at,zone)} · {reasons[e.reason]??states[e.state]} · {e.count} 处</div>)}
			</details>)}
		</>}
	</details>;
}
