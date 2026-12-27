// SPDX-License-Identifier: AGPL-3.0-or-later
import { allocate, combine, collect, decodeTrial, segments } from '@extras/agents/rinspace/RinspaceAgentTrials';
import {combineEvents,parsePlan,type Check} from '@extras/agents/rinspace/RinspaceAgentChecks';
import { validCard } from '@extras/agents/rinspace/RinspaceTaskBoardModel';

jest.mock('@extras/agents/rinspace/RinspaceAgentRuntime',()=>({}));
jest.mock('@extras/agents/rinspace/RinspaceAgentBinding',()=>({}));
jest.mock('@src/services/FileStoreService',()=>({}));
test('same ceiling covers all children, and comparison never silently replaces a paragraph',()=>{
	for(const count of [2,3])for(let total=count;total<500;total++)
		expect(allocate(total,count,500).reduce((a,b)=>a+b,0)).toBe(total);
	expect(()=>allocate(2,3,50)).toThrow();
	expect(()=>allocate(51,2,50)).toThrow();
	const original='one\r\n\r\ntwo\n\nthree';
	expect(segments(original).lines.length).toBe(3);
	expect(combine(original,[['A','B','C'],['x','y','z']],[0,-1,1])).toBe('A\r\n\r\ntwo\n\nz');
	expect(()=>combine(original,[['x']],[0,0,0])).toThrow();
	expect(()=>decodeTrial('{"paragraphs":["a"],"checks":["ok"],"evidence":[]}', 'draft',3)).toThrow();
	expect(collect([{state:'已完成',checks:['P：yes'],evidence:['s']},{state:'未完成'},{state:'已完成',checks:['P：no'],evidence:['s']}]))
		.toEqual({differences:['P · yes / no'],evidence:['s']});
});
test('actor tabs do not expose private file hints',()=>{
	const card={work:'a/1',path:'main.md',id:'a',run:'a',at:0,status:'就绪',diff:0,pending:0};
	expect(validCard(card)).toBe(true);
	expect(validCard({...card,path:'.env'})).toBe(false);
	expect(validCard({...card,work:'https://elsewhere.invalid'})).toBe(false);
});
test('plan import is data only, and replay never duplicates events or skips gaps',()=>{
	const plan=parsePlan('{"kind":"links","zone":"Asia/Shanghai","start":1800000000,"interval":86400,"approval":true,"cap":0}');
	for(const extra of [{kind:'publish'},{cap:1},{script:'run'},{zone:'unknown'},{kind:'compile',entry:'../main.tex'}])
		expect(()=>parsePlan(JSON.stringify({...plan,...extra}))).toThrow();
	const check=(n:number,ids:number[]):Check=>({version:1,id:'id',revision:n,plan,commit:'a'.repeat(40),executor:'v1',state:'queued',expires:1800000001,
		events:ids.map(seq=>({seq,state:'queued',reason:'scheduled',at:1800000000,count:0}))});
	const old=check(2,[1,2]);
	expect(combineEvents(old,check(3,[2,3])).events.map(e=>e.seq)).toEqual([1,2,3]);
	expect(combineEvents(old,check(1,[1]))).toBe(old);
	expect(()=>combineEvents(old,check(4,[4]))).toThrow();
	expect(()=>combineEvents(old,{...old,commit:'b'.repeat(40)})).toThrow();
});

import { AgentPermissions } from '@extras/agents/rinspace/RinspaceAgentPermissionsModel';
test('bounded local approvals cannot authorize publication or cross files or tasks',()=>{
	jest.useFakeTimers();
	try{
		const p=new AgentPermissions('one');
		const edit={path:'chapter.md'};
		p.set(true);
		expect(p.requires('read_project_files',{})).toBe(false);
		expect(p.requires('apply_project_patch',edit)).toBe(true);
		expect(p.remember('apply_project_patch',edit)).toBe(true);
		expect(p.requires('apply_project_patch',edit)).toBe(false);
		expect(p.requires('apply_project_patch',{path:'other.md'})).toBe(true);
		expect(new AgentPermissions('one').requires('apply_project_patch',edit)).toBe(true);
		for(const name of ['push_git_commits','create_git_commit','rename_project_file','delete_project_file']){
			expect(p.remember(name,edit)).toBe(false);
			expect(p.requires(name,edit)).toBe(true);
		}
		expect(p.remember('apply_project_patch',{path:'rinspace.yaml'})).toBe(false);
		jest.advanceTimersByTime(600000);
		expect(p.requires('apply_project_patch',edit)).toBe(true);
		p.set(false);expect(p.requires('push_git_commits',{})).toBe(true);
	}finally{jest.useRealTimers();}
});

import {clearLocal} from '@extras/agents/rinspace/RinspaceAgentCleanup';
import { problemArea } from '@extras/agents/rinspace/RinspaceSettingsModel';
test('local diagnostics distinguish recovery actions',()=>{
	expect(['401','budget','network','503','编译失败'].map(problemArea)).toEqual(['login','budget','network','model','compile']);
});
test('clears one project and forks without enabling access or losing other work',()=>{
	const scope='lin:["alice","work"]';
	const keep=['lin:["bob","work"]:draft','lin:["alice","other"]:draft',scope+':review-mode',scope+':connections',
		'lin:tabs:["alice"]:["a/2","r"]','rinspace-agent:bob:work','lin:preferences:["alice"]'];
	const remove=[scope+':draft',scope+':fork:x:archive','lin:tabs:["alice"]:["a/1","r"]',
		'rinspace-agent:alice:work','rinspace-agent:alice:'+encodeURIComponent('["work","fork","x"]')];
	for(const store of [localStorage,sessionStorage])for(const key of [...keep,...remove])store.setItem(key,'1');
	for(const suffix of [':outbox',':fork:one:reviews']){
		sessionStorage.setItem(scope+suffix,'[1]');
		expect(clearLocal('alice','work','a/1')).toContain('未核对');
		expect(sessionStorage.getItem(remove[0])).toBe('1');
		sessionStorage.removeItem(scope+suffix);
	}
	expect(clearLocal('alice','work','a/1')).toBe('');
	for(const store of [localStorage,sessionStorage]){
		for(const key of remove)expect(store.getItem(key)).toBeNull();
		for(const key of keep){expect(store.getItem(key)).toBe('1');store.removeItem(key);}
	}
});

import {RecoveryJournal} from '@extras/agents/rinspace/RinspaceAgentRecovery';
test('retains interrupted approvals separately from pending bills and never grants a replay',()=>{
	const scope='lin:["amy","book"]';
	const saved=new RecoveryJournal(scope);
	saved.note('a',{bill:true,approval:'push_git_commits'});
	expect(clearLocal('amy','book')).toContain('审批');
	expect(new RecoveryJournal(scope+':fork:child').list()).toEqual([]);
	const restored=new RecoveryJournal(scope);
	expect(restored.list()).toEqual([{run:'a',bill:true,approval:'push_git_commits'}]);
	restored.note('a',{approval:undefined});
	expect(clearLocal('amy','book')).toContain('账单');
	restored.note('a',{bill:undefined});
	expect(clearLocal('amy','book')).toBe('');
});
