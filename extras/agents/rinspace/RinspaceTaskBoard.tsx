// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { referencePath } from './RinspaceAgentFiles';
import { sensitiveData } from './RinspaceAgentPrivacy';

export type Location = { work:string; status:string; path?:string; diff:number; pending:number; run:string };
type Card = Location & { id:string; at:number };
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
const flags=['普通','优先','稍后','归档'] as const;
type Flag=typeof flags[number];
const actions=['定位文件','查看差异','待处理'] as const;
type Action=typeof actions[number];
export function TaskBoard({ actor, item, locate, quiet }: {
	actor:string; item:Location; locate:(action:Action)=>void; quiet:boolean;
}){
	const [id]=useState(()=>crypto.randomUUID());
	const current=useRef({item,locate});
	current.current={item,locate};
	const [peers,update]=useState<Card[]>([]);
	const [open,toggle]=useState(false);
	const [filter,select]=useState('全部');
	const [notice,report]=useState('');
	const [,rerender]=useState(0);
	const channel=useRef<BroadcastChannel|undefined>(undefined);
	const name='lin:tabs:'+JSON.stringify([actor]);
	const key=(card:Card)=>name+':'+JSON.stringify([card.work,card.run||card.id]);
	const flag=(card:Card)=>{
		try{
			const data=JSON.parse(localStorage.getItem(key(card))||'null');
			if(data?.until>Date.now()&&flags.includes(data.flag))return data.flag as Flag;
			if(data)localStorage.removeItem(key(card));
		}catch{/* Optional local preference. */}
		return '普通';
	};
	const announce=()=>channel.current?.postMessage({kind:'card',card:{...current.current.item,id}});
	useEffect(()=>{
		if(!actor || typeof BroadcastChannel==='undefined')return;
		const bus=new BroadcastChannel(name);
		channel.current=bus;
		let last=0;
		bus.onmessage=e=>{
			const v=e.data;
			if(v?.kind==='request' && Date.now()-last>200){last=Date.now();announce();}
			if(v?.kind==='card' && validCard(v.card) && v.card.id!==id){
				const card={...v.card,at:Date.now()};
				update(old=>[card,...old.filter(p=>p.id!==card.id)].slice(0,40));
			}
			if(v?.kind==='leave')update(old=>old.filter(p=>p.id!==v.id));
			if(v?.kind==='show' && v.id===id && actions.includes(v.action) && v.run===current.current.item.run){
				// Only navigate in response to a local click in this tab. A peer can
				// request attention, never type, edit, approve or change the selection.
				report('其他标签页请求'+v.action+'，点击此任务继续。');
				toggle(true);
				try{window.focus();}catch{/* browser focus policy */}
			}
		};
		announce();
		return ()=>{bus.postMessage({kind:'leave',id});bus.close();channel.current=undefined;};
	},[name,id,actor]);
	useEffect(()=>{announce();},[item.work,item.status,item.path,item.diff,item.pending,item.run]);
	useEffect(()=>{
		if(!open)return;
		const refresh=()=>{
			channel.current?.postMessage({kind:'request'});
			update(old=>old.filter(p=>Date.now()-p.at<45000));
		};
		refresh();
		const timer=setInterval(refresh,15000);
		return ()=>clearInterval(timer);
	},[open]);
	const all=[{...item,id,at:Date.now()},...peers];
	const cards=all.filter(card=>{
		const f=flag(card);
		if(filter==='优先'||filter==='稍后'||filter==='归档')return f===filter;
		if(f==='归档')return false;
		if(filter==='待处理')return card.pending>0||['待审阅','等待确认','需要处理'].includes(card.status);
		if(filter==='已完成')return card.status==='已完成';
		return filter==='全部'||filter===card.work;
	}).sort((a,b)=>Number(flag(b)==='优先')-Number(flag(a)==='优先')||a.work.localeCompare(b.work));
	return <details className="lin-review" open={open} onToggle={e=>toggle(e.currentTarget.open)}>
		<summary>本机任务 · {all.length}</summary>
		{open && <>
			<select aria-label="筛选任务" value={filter} onChange={e=>select(e.target.value)}>
				{[...new Set(['全部','优先','待处理','已完成','稍后','归档',...all.map(p=>p.work)])].map(text=><option key={text}>{text}</option>)}
			</select>
			{notice && <small aria-live={quiet?'off':'polite'}>{notice}</small>}
			{cards.map(card=><section key={card.id}>
				<strong>{card.work} · {card.status}</strong> {card.id===id?'当前':'其他标签页'}
				<div>{card.path} · {card.diff} 处差异 · {card.pending} 条待处理</div>
				<select aria-label={card.work+' 任务标记'} value={flag(card)} onChange={e=>{
					try{
						localStorage.setItem(key(card),JSON.stringify({flag:e.target.value,until:Date.now()+7*86400000}));
						rerender(n=>n+1);
					}catch{report('未能保存标记。');}
				}}>{flags.map(f=><option key={f}>{f}</option>)}</select>
				{actions.map((action,i)=><button type="button" key={action}
					disabled={i===0?!card.path:i===1?!card.diff:!card.pending} onClick={()=>{
						if(card.id===id){locate(action);report('');return;}
						channel.current?.postMessage({kind:'show',id:card.id,run:card.run,action});
						report('已通知 '+card.work+'。若浏览器限制切换，请回到原标签页。');
					}}>{action}</button>)}
			</section>)}
		</>}
	</details>;
}
