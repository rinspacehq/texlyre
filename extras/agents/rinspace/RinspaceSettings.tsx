// SPDX-License-Identifier: AGPL-3.0-or-later
import {useRef,useState,useEffect} from 'react';
import {clearLocal} from './RinspaceAgentCleanup';

const labels={
	login:'登录状态',budget:'善功和配额',network:'网络连接',model:'模型服务',compile:'编译器',other:'本机环境',
};
export function problemArea(error:string):keyof typeof labels{
	if(/登录|会话|unauth|session|401/i.test(error))return 'login';
	if(/预算|善功|余额|限流|频繁|quota|budget|429/i.test(error))return 'budget';
	if(/编译|诊断|compile|typst|latex/i.test(error))return 'compile';
	if(/网络|中断|断开|超时|offline|network|fetch|timeout/i.test(error))return 'network';
	if(/模型|服务|回合|model|503|依赖/i.test(error))return 'model';
	return 'other';
}
const aliases: Record<string, string> = {
	'权限': '授权 审批 推送 permissions approval safety push',
	'技能': '模板 提示词 角色 skills templates prompts role',
	'索引': '缓存 index cache',
	'外部': '检索 联网 research connectors network mcp',
	'偏好': '记忆 preferences memory',
	'安静': '语音 动效 quiet voice sound',
	'自检': '诊断 帮助 登录 配额 编译 故障 隐私 关闭 diagnostics help login offline privacy clear reset disable compile',
	'校验': 'policy audit',
	'善功': '预算 额度 模型 budget model quota',
	'引用': '改名 references rename',
};

export function SettingsSearch() {
	const [text, edit] = useState('');
	const [empty, setEmpty] = useState(false);
	const box = useRef<HTMLInputElement>(null);
	const status = useRef<HTMLElement>(null);
	useEffect(() => {
		const input = box.current;
		const reset = () => edit('');
		input?.addEventListener('lin-reset', reset);
		return () => input?.removeEventListener('lin-reset', reset);
	}, []);
	useEffect(() => {
		const panel = box.current?.parentElement;
		if (!panel) return;
		const key = text.trim().toLowerCase();
		// Restore only items that this filter hid. An unavailable action must
		// never become visible merely because a search was cleared.
		const hidden = new Set<HTMLElement>();
		const filter = () => {
			let matches = 0;
			for (const el of Array.from(panel.children)) {
				if (!(el instanceof HTMLElement) || el === box.current || el === status.current ||
					(el.hidden && !hidden.has(el))) continue;
				const title = (el.querySelector('summary') ?? el).textContent ?? '';
				const words = [title, ...Object.entries(aliases).flatMap(([term, value]) => title.includes(term) ? [value] : [])];
				const match = words.join(' ').toLowerCase().includes(key);
				if (match) matches++;
				if (!match) hidden.add(el);
				el.hidden = !match;
			}
			setEmpty(!!key && !matches);
		};
		filter();
		const observer = new MutationObserver(filter);
		observer.observe(panel, {childList: true, subtree: true, characterData: true});
		return () => {
			observer.disconnect();
			for (const el of hidden) el.hidden = false;
		};
	}, [text]);
	return <>
		<input ref={box} type="search" aria-label="搜索设置 / Search settings" value={text} placeholder="搜索设置"
			onChange={e => edit(e.target.value)} onKeyDown={e => {
				if (e.nativeEvent.isComposing || e.keyCode === 229) return;
				if (e.key === 'Escape' && text) {
					e.preventDefault();
					e.stopPropagation();
					edit('');
				}
				if (e.key !== 'Enter') return;
				e.preventDefault();
				e.stopPropagation();
				if (!text.trim()) return;
				const item = Array.from(box.current?.parentElement?.children ?? []).find(el =>
					el !== box.current && el !== status.current && el instanceof HTMLElement && !el.hidden &&
					(el.matches('details, button:enabled') || el.querySelector('input:enabled, select:enabled')));
				if (item instanceof HTMLDetailsElement) {
					item.open = true;
					item.querySelector('summary')?.focus();
				} else if (item instanceof HTMLButtonElement) item.focus();
				else item?.querySelector<HTMLElement>('input:enabled, select:enabled')?.focus();
			}}/>
		<small ref={status} hidden={!empty} role="status">没有匹配的设置</small>
	</>;
}

export function SelfCheck({actor,project,work,error,online,blocked,shutdown,refresh}:{
	actor:string;project:string;work?:string;error:string;online:boolean;blocked:boolean;shutdown:(purge:boolean)=>void;refresh:()=>void;
}){
	const [report,show]=useState('');
	const [confirm,ask]=useState(false);
	const area=problemArea(error);
	const inspect=()=>{
		const items=[navigator.onLine?'浏览器在线':'浏览器离线',online?'已加载服务配置':'服务配置未就绪',
			globalThis.crypto?.subtle?'摘要可用':'摘要不可用',globalThis.indexedDB?'项目存储接口可用':'项目存储接口不可用'];
		try{
			const key='lin-test-'+crypto.randomUUID();sessionStorage.setItem(key,'1');sessionStorage.removeItem(key);
			items.push('会话存储可用');
		}catch{items.push('会话存储不可用');}
		show(items.join(' · '));
	};
	return <details className="lin-self">
		<summary>本地自检、清理和停用</summary>
		<p>Ctrl / ⌘ + Alt + I 打开命令。Ctrl / ⌘ + Alt + L 行内写作。Enter 发送，Alt + Enter 排队。</p>
		<p>提问和规划只读。编辑能改文件。启用逐次审批可在落笔前查看操作。来源和选区随消息发送。</p>
		{error&&<p>检查 {labels[area]} · {area==='budget'?'核对任务上限和未结算回合。':
			area==='compile'?'重新编译当前版本并定位首个错误。':area==='login'?'登录后重新连接。':
			area==='network'?'连接恢复后先核对回执。':'检查连接和模型能力后重试。'}</p>}
		<button type="button" onClick={inspect}>运行本地自检</button>
		{error&&<button type="button" disabled={blocked} onClick={refresh}>刷新服务配置</button>}
		<p>清理会移除当前作品在本页的对话、输入草稿和索引，以及本机作品偏好与技能。个人偏好、作品文件、后台计划和服务端账单保留。</p>
		<button type="button" disabled={blocked} onClick={()=>{
			if(!confirm){ask(true);return;}
			const reason=clearLocal(actor,project,work);
			if(reason){show(reason);ask(false);}else shutdown(true);
		}}>{confirm?'确认清理作品的本机数据':'清理本机数据'}</button>
		{confirm&&<button type="button" onClick={()=>ask(false)}>保留数据</button>}
		<button type="button" disabled={blocked} onClick={()=>shutdown(false)}>在本作品停用琳</button>
		{blocked&&<small>先结束任务并核对待处理项。</small>}
		{report&&<p role="status">{report}</p>}
	</details>;
}
