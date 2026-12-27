// SPDX-License-Identifier: AGPL-3.0-or-later
import * as Y from 'yjs';
import { fileStoreService as files } from '../../../src/services/FileStoreService';
import { createRinspaceAgentTools, prepareRename, applyRename, undoAgentPatch } from '../../../extras/agents/rinspace/RinspaceAgentTools';
import { saveReviews, savedReviews } from '../../../extras/agents/rinspace/RinspaceAgentReview';
import { WorkIndex } from '../../../extras/agents/rinspace/RinspaceAgentIndex';
import { collabService } from './host';

const projectId = 'isolated-review';
const original = {
	'index.md': '- a.md\n- b.md\n- c.md',
	'a.md': '# A\n## 定理 {#lemma-a}',
	'b.md': '# B\n[定理](#lemma-a)\n[相似](#lemma-ab)\n[外部](https://example.org/#lemma-a)',
	'c.md': '# C\n见 @lemma-a\n~~~md\n@lemma-a\n~~~',
};
const check = (ok,step) => { if (!ok) throw Error(step); };
const source = async id => (await files.getFile(id)).content;
const stored = async path => files.getFileByPath('/'+path,false);
const scope = 'review-test';
async function run(){
	files.setProjectId(projectId);
	await files.initialize();
	const history = savedReviews(scope);
	const afterRefresh = sessionStorage.getItem('stage')==='restore';
	if (!afterRefresh) {
		for (const [path,content] of Object.entries(original)) {
			await files.db.put('files',{id:path,name:path,path:'/'+path,content,type:'file',
				documentId:path==='b.md'?'linked':undefined,isDeleted:false,isBinary:false,
				lastModified:1,size:new TextEncoder().encode(content).length});
		}
	}
	const doc = new Y.Doc();
	const live = doc.getText('proof');
	live.insert(0,await source('b.md'));
	// Transport is local. Exercise live Y.Text input plus actual IndexedDB transactions.
	collabService.readDocumentContent = async () => live.toString();
	collabService.updateDocumentContent = async (_project,_id,compute,{edits,origin}) => {
		const expected = compute(live.toString());
		doc.transact(() => {
			for (const part of edits.slice().reverse()) {
				live.delete(part.from,part.to-part.from);
				live.insert(part.from,part.insert);
			}
		},origin);
		check(live.toString()===expected,'text update');
	};
	const host = {
		projectId,runId:'test',index:new WorkIndex(projectId),isActive:()=>true,
		entryPoint:()=>({book:true,entry:'index.md'}),getDocuments:()=>[],
		readOpenFileContent:()=>undefined,prepareOpenFileEdit:async()=>{},
		applyOpenFileEdits:id=>id==='c.md'?'conflict':'not-open',
		beforeWrite:receipt=>check(saveReviews(scope,[...history,{...receipt,pending:true}]),'pending'),
		onPatch:receipt=>{ history.push(receipt); check(saveReviews(scope,history),'saved'); },
	};
	if(!afterRefresh){
		const tools = createRinspaceAgentTools(host).tools;
		const call = async (name,input) => {
			const tool = tools.find(item=>item.name===name);
			const result = await tool.execute(input,{agentId:'review',iteration:0,toolCallId:name});
			check(result.ok,name);
			return result;
		};
		const path = 'scratch.md', next = 'moved.md';
		const {contentSha256:expectedSha256} = await call('create_project_file',{path,content:'暂存'});
		await call('rename_project_file',{path,newPath:next,expectedSha256});
		await call('delete_project_file',{path:next,expectedSha256});
		check(!await stored(next),'deleted');
		const args = [host,'symbol','lemma-a','lemma-z'];
		const plan = await prepareRename(...args);
		check(!plan.problems.length && plan.items.length===3,'preview');
		const batch = await applyRename(...args,plan);
		check(batch.completed.length===2 && batch.remaining[0]?.path==='c.md','partial');
		check(await source('b.md')===original['b.md'].replace('#lemma-a)','#lemma-z)'),'only local reference');
		check(await source('c.md')===original['c.md'],'failed target');
		sessionStorage.setItem('stage','restore');
		return {reload:true};
	}
	check(history.length===6 && history[5].pending && !savedReviews(scope+'-other').length,'rehydrated');
	const [create,move,remove,first,second,pending] = history;
	const refused = async receipt => {
		let rejected = false;
		try { await undoAgentPatch(host,receipt); } catch { rejected = true; }
		check(rejected,'unsafe undo');
	};
	await refused(pending);
	const peer = new Y.Doc();
	Y.applyUpdate(peer,Y.encodeStateAsUpdate(doc));
	peer.getText('proof').insert(0,'协作前言\n');
	Y.applyUpdate(doc,Y.encodeStateAsUpdate(peer));
	live.insert(live.length,'\n用户后记');
	await undoAgentPatch(host,second,0);
	check(await source('b.md')==='协作前言\n'+original['b.md']+'\n用户后记','authors');
	check(await source('a.md')===original['a.md'].replace('lemma-a','lemma-z'),'partial undo');
	await undoAgentPatch(host,first);
	check(await source('a.md')===original['a.md'],'other undo');
	await undoAgentPatch(host,remove);
	check((await stored('moved.md'))?.id===create.fileId,'undelete');
	await undoAgentPatch(host,move);
	check((await stored('scratch.md'))?.id===create.fileId,'unrename');
	await files.updateFileContentIfUnchanged(create.fileId,'暂存','更新');
	await refused(create);
	check(await source(create.fileId)==='更新','protect peer');
	await files.updateFileContentIfUnchanged(create.fileId,'更新','暂存');
	await undoAgentPatch(host,create);
	check(!await stored('scratch.md'),'uncreate');
	peer.destroy();
	doc.destroy();
	return {reloaded:true,partial:2,undo:5,protected:2,authors:3};
}
window.replay = run();
