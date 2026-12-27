// SPDX-License-Identifier: AGPL-3.0-or-later
import { referencePath } from './RinspaceAgentFiles';
import { sensitiveData } from './RinspaceAgentPrivacy';

export type Location = { work:string; status:string; path?:string; diff:number; pending:number; run:string };
export type Card = Location & { id:string; at:number };
const idPattern=/^[a-zA-Z0-9_-]{1,80}$/;
const states=['等待确认','编译中','查找中','正在启动','运行中','已停止','恢复中','需要处理','待审阅','待处理','已完成','就绪','连接中'];
export function validCard(value:Card){
	return value && typeof value.id==='string' && typeof value.work==='string' && idPattern.test(value.id) && typeof value.run==='string' && value.run.length<=80 &&
		/^[a-zA-Z0-9_.-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/.test(value.work) &&
		Object.keys(value).every(key=>['id','work','status','path','diff','pending','run','at'].includes(key)) &&
		!sensitiveData(value) && states.includes(value.status) &&
		(value.path===undefined||typeof value.path==='string' && referencePath({type:'file',path:value.path})===value.path) &&
		[value.diff,value.pending].every(n=>Number.isSafeInteger(n)&&n>=0);
}
