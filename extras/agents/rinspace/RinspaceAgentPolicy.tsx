// SPDX-License-Identifier: AGPL-3.0-or-later
import { useSyncExternalStore } from 'react';
import { sensitiveData, privateNotice } from './RinspaceAgentPrivacy';

const labels = {
	session:'会话开始', input:'用户输入', before:'工具执行前', write:'落笔前', after:'工具返回', error:'发生错误',
};
const checks = {
	ok:'通过', access:'权限或任务范围不匹配', readonly:'只读限制', superseded:'已收到新指令',
	private:'包含凭据', author:'作品规范不符', invalid:'结果不可用', fault:'校验异常，操作已停止',
};
type Phase = keyof typeof labels;
type Rule = keyof typeof checks;
type Event = { phase:Phase; rule:Rule; turn:number; number:number };
export class PolicyJournal {
	private events:Event[] = [];
	private subscribers = new Set<()=>void>();
	private turn = 0;
	private number = 0;
	list = () => this.events as readonly Event[];
	subscribe = (fn:()=>void) => { this.subscribers.add(fn); return ()=>{this.subscribers.delete(fn);}; };
	clear() { this.events = []; this.turn = 0; this.number = 0; this.notify(); }
	private notify() { for (const fn of this.subscribers) fn(); }
	add(phase: Phase, rule:Rule='ok') {
		if (phase==='input') this.turn++;
		this.events = [...this.events.slice(-95),{phase,rule,turn:this.turn,number:++this.number}];
		this.notify();
	}
}

// Only host-owned synchronous checks can run here. There is no external script
// interpreter. Asynchronous decisions and slow checks cannot grant permission.
export function guard(journal:PolicyJournal|undefined, phase:'before'|'write', input:unknown,
	check:()=>string|undefined) {
	try {
		const started = performance.now();
		if (sensitiveData(input)) { journal?.add(phase,'private'); return privateNotice; }
		const reason = check();
		if ((reason !== undefined && (typeof reason !== 'string' || !reason.trim())) || performance.now()-started>100)
			throw new Error();
		journal?.add(phase,reason?'access':'ok');
		return reason;
	} catch {
		journal?.add('error','fault');
		return '权限校验失败，未执行。请核对当前能力后重试。';
	}
}

export function PolicyLog({ journal }:{journal:PolicyJournal}) {
	const events = useSyncExternalStore(journal.subscribe,journal.list);
	return <details>
		<summary>本次校验 · {events.length}</summary>
		<small>项目文件不能注册脚本。仅记录事件编号和结果。</small>
		{events.slice().reverse().map(e=><div key={e.number}>#{e.number} · 指令 {e.turn} · {labels[e.phase]} · {checks[e.rule]}</div>)}
	</details>;
}
