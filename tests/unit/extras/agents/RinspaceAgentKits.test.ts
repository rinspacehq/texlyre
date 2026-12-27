// SPDX-License-Identifier: AGPL-3.0-or-later
import { WritingKits, applies, parseKit, migrateKit, expand, pathRules } from '@extras/agents/rinspace/RinspaceAgentKits';
import { AgentPreferences } from '@extras/agents/rinspace/RinspaceAgentPreferencesModel';
import { sensitiveData } from '@extras/agents/rinspace/RinspaceAgentPrivacy';

beforeEach(()=>{ localStorage.clear(); sessionStorage.clear(); });
test('specific paths, priority and conflicting sources',()=>{
	expect(applies('章/**/*.md','章/序.md')).toBe(true);
	expect(applies('章/**/*.md','章/a/b/序.md')).toBe(true);
	expect(applies('章/**/*.md','章/a.tex')).toBe(false);
	expect(applies('**/*','../main.md')).toBe(false);
	const rules='**/* A=default\n章/*.md A=chapter\n章/*.tex A=latex';
	const path='章/一.md';
	const kits=new WritingKits('book');
	kits.configure(rules);
	const prefs = new AgentPreferences('me','book','task');
	prefs.write('project',{text:'A=project',enabled:true});
	expect(kits.begin(path,'edit',prefs)).toEqual({references:[{path:'路径规范 · 章/*.md',text:'A = chapter'}]});
	expect(pathRules(rules,path).conflicts[0]).toContain('覆盖 **/*');
	prefs.write('session',{text:'A=session',enabled:true});
	expect(kits.begin(path,'edit',prefs).references[0].text).toBe('A = session');
});
test('roles are opt-in, bounded, revocable across tabs and pinned to a version',()=>{
	const kits=new WritingKits('one');
	expect(kits.begin('x.md','edit')).toEqual({references:[]});
	kits.select('review','x.md');
	const read = kits.begin('x.md','edit');
	expect(read.tools).not.toContain('apply_project_patch');
	expect(kits.deny('apply_project_patch',{path:'x.md'})).toBeTruthy();
	expect(kits.deny('search_project',{})).toBeUndefined();
	new WritingKits('one').change('review','toggle');
	expect(kits.deny('search_project',{})).toBeTruthy();
	expect(()=>kits.begin('x.md','edit')).toThrow();
	expect(()=>new WritingKits('two').select('review','x.md')).not.toThrow();
	kits.select('proofread','x.md',true);
	expect(kits.begin('x.md','ask').tools).not.toContain('apply_project_patch');
	expect(kits.begin('x.md','edit').tools).toContain('apply_project_patch');
	expect(kits.deny('apply_project_patch',{path:'y.md'})).toBeTruthy();
	expect(kits.deny('apply_project_patch',{path:'x.md'})).toBeUndefined();
	expect(kits.deny('push_git_commits',{})).toBeTruthy();
	expect(()=>kits.begin('y.md','edit')).toThrow();
});
test('install, upgrade, disable, roll back, reopen with no script loader',()=>{
	const a = migrateKit('规则','简洁');
	const b={...a,version:2,detail:'分行'};
	expect(expand(a,{范围:'main.md'})).toContain('main.md');
	expect(()=>parseKit(JSON.stringify({...a,script:'run'}))).toThrow(/script/);
	expect(()=>parseKit(JSON.stringify({...a,role:'superuser'}))).toThrow();
	const kits = new WritingKits('one');
	kits.install(a); expect(()=>kits.select(a.id,'x.md')).toThrow();
	kits.change(a.id,'toggle'); kits.select(a.id,'x.md');
	expect(kits.begin('x.md','ask').references[0].text).toBe('简洁');
	kits.install(b); kits.change(a.id,'toggle');
	expect(()=>kits.begin('x.md','edit')).toThrow();
	kits.change(a.id,'revert');
	const next=new WritingKits('one').editions.at(-1)!;
	expect(next.enabled).toBe(false); expect(next.kit).toEqual(a); expect(next.previous).toEqual(b);
});
test('credential assignments are also detected in structured content without blocking technical terms',()=>{
	expect(sensitiveData({ text:'a token or secret key authorizes a document',key:'citation identifier' })).toBe(false);
	expect(sensitiveData({ data:[{password:'abcdef123456'}] })).toBe(true);
	expect(sensitiveData({ text:'Authorization: Bearer 0123456789abcdefgh' })).toBe(true);
});

import { guard, PolicyJournal } from '@extras/agents/rinspace/RinspaceAgentPolicyModel';
test('host checks fail closed and do not include instructions, credentials or filenames in the journal',()=>{
	const journal=new PolicyJournal();
	journal.add('session');
	journal.add('input');
	expect(guard(journal,'before',{},()=>{throw Error('private-path');})).toMatch(/未执行/);
	expect(guard(journal,'write',{},()=>'private-path')).toBe('private-path');
	expect(guard(journal,'write',{password:'private-path'},()=>undefined)).toMatch(/凭据/);
	expect(guard(journal,'write',{},()=>Promise.resolve() as unknown as string)).toMatch(/未执行/);
	expect(JSON.stringify(journal.list())).not.toContain('private-path');
	for(let i=0;i<100;i++) journal.add('after');
	expect(journal.list()).toHaveLength(96);
});

test('a restored draft cannot shed its tool restrictions when the kit is revoked',()=>{
	const pinned=new WritingKits('one','one');
	pinned.select('summary','x.md');
	const restored=new WritingKits('one','one');
	expect(restored.stale).toBe(false);
	expect(restored.begin('x.md','edit').tools).not.toContain('apply_project_patch');
	new WritingKits('one').change('summary','toggle');
	const revoked=new WritingKits('one','one');
	expect(revoked.stale).toBe(true);
	expect(()=>revoked.begin('x.md','edit')).toThrow();
	expect(new WritingKits('one','fork').selected).toBe('');
	revoked.select('','x.md');
	expect(new WritingKits('one','one').selected).toBe('');
	sessionStorage.setItem('one:kit-pin','{}');
	expect(new WritingKits('one','one').stale).toBe(true);
});
