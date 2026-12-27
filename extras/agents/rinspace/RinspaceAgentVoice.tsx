// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { privateNotice, sensitive } from './RinspaceAgentPrivacy';

type Recognition = {
	processLocally:boolean; lang:string; continuous:boolean; interimResults:boolean;
	abort:()=>void; start:()=>void; stop:()=>void;
	onresult: ((event:{results:ArrayLike<{0:{transcript:string};isFinal:boolean}>})=>void)|null;
	onend:(()=>void)|null; onerror:((event:{error:string})=>void)|null;
};
type Engine = {
	new ():Recognition;
	available?:(options:{langs:string[];processLocally:boolean})=>Promise<string>;
};
const symbols:Record<string,string> = {
	'\\frac':'分数','\\sqrt':'根号','\\sum':'求和','\\int':'积分','\\alpha':'阿尔法','\\beta':'贝塔',
	'\\leq':'小于等于','\\geq':'大于等于','\\infty':'无穷','\\times':'乘','\\cdot':'乘',
	'=':'等于','+':'加','-':'减','/':'除以','^':'上标','_':'下标','{':'左花括号','}':'右花括号',
};
export function speakText(text:string){
	return text.replace(/\\[a-zA-Z]+|[=+\/^_{}-]/g,s=>' '+(symbols[s]??s)+' ').replace(/\s+/g,' ').trim();
}
type VoiceEnv = Window & {SpeechRecognition?: Engine; webkitSpeechRecognition?:Engine};
export function AgentVoice({draft,answer,quiet,append}:{
	draft:string; answer?:string; quiet:boolean; append:(text:string)=>void;
}){
	const [notice,say]=useState('');
	const [value,edit]=useState('');
	const [listening,mark]=useState(false);
	const [speaking,read]=useState(false);
	const active=useRef<Recognition|undefined>(undefined);
	const playback=useRef<SpeechSynthesisUtterance|undefined>(undefined);
	const stamp=useRef(0);
	const stopRead=()=>{
		if(playback.current){
			playback.current.onend=playback.current.onerror=null;
			playback.current=undefined; window.speechSynthesis.cancel();
		}
		read(false);
	};
	const stopMic=()=>{
		stamp.current++;
		const engine=active.current;
		active.current=undefined;
		if(engine){
			engine.onend=engine.onerror=engine.onresult=null;
			try {engine.abort();} catch { /* already stopped */ }
		}
		mark(false);
	};
	const close=()=>{stopMic(); stopRead(); edit(''); say('');};
	useEffect(()=>{
		const leave=()=>{if(document.hidden)close();};
		document.addEventListener('visibilitychange',leave);
		window.addEventListener('pagehide',close);
		return ()=>{document.removeEventListener('visibilitychange',leave);window.removeEventListener('pagehide',close);close();};
	},[]);
	useEffect(()=>{if(quiet)stopRead();},[quiet]);
	const listen=async()=>{
		if(listening) return;
		stopRead(); say('');
		const env=window as VoiceEnv;
		const Engine=env.SpeechRecognition??env.webkitSpeechRecognition;
		const id=++stamp.current;
		mark(true);
		try{
			if(!Engine?.available || await Engine.available({langs:['zh-CN'],processLocally:true})!=='available')
				throw new Error();
			if(stamp.current!==id || document.hidden)return;
			const engine=new Engine();
			if(!('processLocally' in engine))throw new Error();
			engine.processLocally=true;
			if(!engine.processLocally)throw new Error();
			engine.lang='zh-CN';engine.continuous=true;engine.interimResults=true;
			active.current=engine;
			engine.onresult=event=>{
				if(stamp.current!==id)return;
				const next=Array.from(event.results,r=>r[0].transcript).join('');
				edit((value+next).slice(0,8000));
			};
			engine.onerror=event=>{
				if(stamp.current!==id)return;
				say(event.error==='not-allowed'?'麦克风未授权，可继续打字。':'听写已中止，请核对文字。');
				stopMic();
			};
			engine.onend=()=>{if(stamp.current===id)stopMic();};
			engine.start();
		} catch {
			if(stamp.current===id){stopMic();say('本机中文听写不可用，可继续打字。');}
		}
	};
	const speak=(text:string)=>{
		stopRead();say('');
		if(!text.trim()||quiet||listening)return;
		if(sensitive(text)){say(privateNotice);return;}
		try{
			const synth=window.speechSynthesis;
			const voice=synth.getVoices().find(v=>v.localService && /^zh[-_]/i.test(v.lang));
			if(!voice || synth.speaking || synth.pending)throw new Error();
			const speech=new SpeechSynthesisUtterance(speakText(text.slice(0,3000)));
			speech.voice=voice;speech.lang=voice.lang;
			speech.onend=speech.onerror=()=>{if(playback.current===speech){playback.current=undefined;read(false);}};
			playback.current=speech;
			read(true);synth.speak(speech);
		}catch {stopRead();say('没有可用的本机中文语音。');}
	};
	return <details className="lin-review lin-voice" onToggle={e=>{if(!e.currentTarget.open)close();}}>
		<summary>听写和朗读{listening?' · 麦克风使用中':''}</summary>
		<div role="status">{listening?'麦克风启动中或正在听写':'麦克风已关闭'} · {notice}</div>
		<button type="button" onClick={()=>listening?stopMic():void listen()}>{listening?'停止听写':'开始本机听写'}</button>
		<textarea rows={2} maxLength={8000} aria-label="听写草稿" readOnly={listening} value={value} onChange={e=>edit(e.target.value)}/>
		<button type="button" disabled={listening||!value.trim()} onClick={()=>{append(value);edit('');}}>填入消息</button>
		{!quiet && <>
			<button type="button" disabled={listening||!(value||draft)} onClick={()=>speak(value||draft)}>读回草稿</button>
			{answer && <button type="button" disabled={listening} onClick={()=>speak(answer)}>朗读答复</button>}
			{speaking && <button type="button" onClick={stopRead}>停止朗读</button>}
			{(value||draft||answer||'').length>3000 && <small>朗读前 3000 字。</small>}
		</>}
	</details>;
}
