// SPDX-License-Identifier: AGPL-3.0-or-later
import type {HostContext,WorkspaceBinding} from '@/workspace/contracts';
import {fileStoreService} from '@/services/FileStoreService';
import {loadRinspaceSession} from '../../workspace/rinspace/RinspaceSession';
import {loadSynchronizedAgentBinding} from './RinspaceAgentBinding';

export type Managed=Extract<HostContext,{mode:'managed'}>;
export const operations={references:'引用检查',links:'相对链接检查',compile:'隔离编译'};
export const states={approval:'待审批',leased:'执行中',queued:'等待中',paused:'已暂停',cancelled:'已终止',done:'已完成'};
export type Plan={kind:keyof typeof operations;entry?:string;zone:string;start:number;interval:number;cap:0;approval:boolean};
type Event={seq:number;at:number;state:keyof typeof states;reason:string;count:number};
type Report={files:number;count:number;source:string;artifact?:string;findings?:{code:string;file:string;line:number}[]};
export type Check={version:1;id:string;revision:number;commit:string;executor:string;plan:Plan;state:keyof typeof states;
	next?:number;deadline?:number;expires:number;result?:Report;previous?:Report;events:Event[]};
export type Action='list'|'read'|'create'|'approve'|'reject'|'pause'|'cancel'|'schedule'|'remove';
export function parsePlan(text:string):Plan{
	if(text.length>1200)throw new Error();
	const p=JSON.parse(text);
	if(!p||typeof p!=='object'||Object.keys(p).some(k=>!['kind','entry','zone','start','interval','cap','approval'].includes(k))||
		!Object.hasOwn(operations,p.kind)||typeof p.zone!=='string'||!p.zone||!Number.isSafeInteger(p.start)||p.start<1||
		![0,86400,604800].includes(p.interval)||p.cap!==0||typeof p.approval!=='boolean'||
		(p.kind==='compile'?typeof p.entry!=='string'||!/^([\p{L}\p{N}_-][\p{L}\p{N}_. -]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.(tex|typ)$/u.test(p.entry):!!p.entry))
		throw new Error();
	new Intl.DateTimeFormat(undefined,{timeZone:p.zone}).format(p.start*1000);
	return p;
}
export function combineEvents(old:Check|undefined, fresh:Check){
	if(!fresh||fresh.version!==1||typeof fresh.id!=='string'||typeof fresh.executor!=='string'||!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(fresh.commit)||
		!Object.hasOwn(states,fresh.state)||!Number.isSafeInteger(fresh.revision)||fresh.revision<1||
		!Array.isArray(fresh.events)||fresh.events.length>256)throw new Error();
	parsePlan(JSON.stringify(fresh.plan));
	if(old&&(old.id!==fresh.id||old.commit!==fresh.commit||old.executor!==fresh.executor))throw new Error();
	const events=old?[...old.events]:[];
	let cursor=old?.revision??0;
	for(const e of fresh.events){
		if(!Number.isSafeInteger(e.seq)||typeof e.reason!=='string'||!Object.hasOwn(states,e.state))throw new Error();
		if(e.seq<=cursor)continue;
		if(cursor && e.seq!==cursor+1)throw new Error('事件缺失，请刷新。');
		events.push(e);cursor=e.seq;
	}
	if(old&&fresh.revision<old.revision)return old;
	if(cursor!==fresh.revision)throw new Error();
	return {...fresh,events:events.slice(-256)};
}
export async function checkRequest(ctx:Managed,project:string,signal:AbortSignal,action:Action,
	original?:Check,plan?:Plan,pinned?:WorkspaceBinding,requestId=crypto.randomUUID()){
	const binding=await loadSynchronizedAgentBinding(ctx,project,signal);
	const session=await loadRinspaceSession(fetch,signal);
	signal.throwIfAborted();
	if(session.user.id!==ctx.identity.actorId||fileStoreService.getCurrentProjectId()!==project||
		(pinned&&binding.baseCommit!==pinned.baseCommit)||action==='approve'&&binding.baseCommit!==original?.commit)
		throw new Error('任务版本已变化。');
	const response=await fetch('/rinspace/api/editor/v1/agent/checks',{credentials:'include',cache:'no-store',redirect:'error',method:'POST',
		headers:{'Content-Type':'application/json',Accept:'application/json','X-Rinspace-CSRF':session.csrfToken},signal,
		body:JSON.stringify({version:1,projectId:project,requestId,binding,id:original?.id,after:action==='read'?original?.revision:0,
			plan:action==='create'?plan:undefined,input:{action,revision:original?.revision??0,
				...(action==='schedule'&&plan?{at:plan.start,interval:plan.interval,zone:plan.zone}:{})}})});
	if(!response.ok)throw new Error();
	if(action==='remove')return [];
	const value=await response.json();
	signal.throwIfAborted();
	if(action==='list'){
		if(value?.version!==1||!Array.isArray(value.tasks)||value.tasks.length>100)throw new Error();
		return (value.tasks as Check[]).map(task=>combineEvents(undefined,task));
	}
	return [combineEvents(action==='read'?original:undefined,value)];
}
