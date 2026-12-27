// SPDX-License-Identifier: AGPL-3.0-or-later
import { RinspaceAgentController } from 'replay-runtime';
import { createRinspaceAgentTools } from 'replay-tools';
import { SearchService } from 'replay-search';
import { writes } from './host';

const usage = {inputTokens:1, outputTokens:1, cacheReadTokens:0, cacheWriteTokens:0};
const host = {projectId:'project', isActive:()=>true, readOpenFileContent:()=>undefined};
const config = {enabled:true, model:'scripted', maxIterations:10, maxOutputTokens:2000, maxGoodness:128};
const turn = async (at, scenario = 'missing') => {
	const controller = RinspaceAgentController.restore('test-run', config, host, [], usage);
	let view, count = 0, accepted = false;
	const events = [];
	controller.subscribe(value => { view = value.snapshot; });
	window.fetch = async (url, options) => {
		if (url === '/api/identity/v1/session') return Response.json({
			status:'authenticated', csrfToken:'fixture', user:{id:'fixture', sessionEpoch:1, identityVersion:1},
			currentSession:{sid:'session', version:1},
		});
		if (!url.endsWith('/turns')) throw Error('unexpected request');
		count++;
		const messages = JSON.parse(options.body).messages;
		events.push('request');
		const correction = '只改第一行';
		const copies = messages.filter(m => m.role === 'user' && m.content.some(p => p.text === correction));
		if (copies.length > 1) throw Error('duplicate correction');
		if (copies.length && !events.includes('delivered')) events.push('delivered');
		if (at === count) {
			accepted = controller.supplement(correction, 'steer');
			events.push('steer');
		}
		let response;
		if (scenario === 'loop') {
			response = {toolCalls:[{name:'search_project',input:{query:'证明'},id:'repeat-'+count}],finishReason:'tool-calls'};
		} else if (scenario === 'batch') {
			response = count === 1 ? {toolCalls:[1,2,3].map(n => ({
				name:'read_project_files',input:{files:[{path:'absent-'+n+'.md'}]},id:'bad-'+n,
			})),finishReason:'tool-calls'} : count === 2 ? {
				toolCalls:[{name:'read_project_files',input:{files:[{path:'chapters/02.md'}]},id:'good'}],
				finishReason:'tool-calls',
			} : {text:'完毕',finishReason:'stop'};
			if (count === 3) {
				const result = messages.flatMap(m=>m.content).find(p=>p.toolCallId==='good' && p.type==='tool-result');
				if (!result?.output?.ok) throw Error('read after failed batch did not recover');
				events.push('recovered');
			}
		} else response = count > 3 ? {text:'完毕', finishReason:'stop'} : {
			toolCalls:[{name:'read_project_files', input:{files:[{path:'missing'+count+'.md'}]}, id:'op-'+count}],
			finishReason:'tool-calls',
		};
		return Response.json({usage,requestId:'req-'+count,...response});
	};
	await controller.run('修改证明');
	return {at, count, accepted, events, unsent:controller.takeUnsent().length, status:view.status, writes};
};
async function run() {
	const service = new SearchService();
	const find = async (q,s=service) => (await s.search(q,{includeFilenames:false})).length;
	const serial = [await find('证明'),await find('公式')];
	const shared = await Promise.all([find('证明'),find('公式')]);
	const isolated = await Promise.all([find('证明',new SearchService()),find('公式',new SearchService())]);
	const pairSearch = async queries => {
		const search = createRinspaceAgentTools(host).tools.find(t => t.name === 'search_project');
		return Promise.all(queries.map(async query => {
			const response = await search.execute({query}, {signal:new AbortController().signal,toolCallId:query});
			return response.results.length;
		}));
	};
	const pair = await pairSearch(['证明','公式']);
	let doubleHits = 0;
	if (!RELEASED) {
		for (let i = 0; i < 100; i++) {
			const matches = await pairSearch(i%2 ? ['证明','公式'] : ['公式','证明']);
			if (matches.every((n,j) => n === serial[j])) doubleHits++;
		}
	}
	const trials = [await turn(2),await turn(3)];
	const reversed = async () => {
		let scans = 0, active = true;
		const original = SearchService.prototype.search;
		SearchService.prototype.search = function(...args) {
			scans++;
			return original.apply(this, args);
		};
		try {
			const tools = createRinspaceAgentTools({...host, isActive:()=>active});
			const search = tools.tools.find(t=>t.name==='search_project');
			const run = query => search.execute({query}, {signal:new AbortController().signal,toolCallId:'scan'});
			const hits = [];
			for (const order of [['公式','证明'],['证明','公式']]) {
				const results = await Promise.all(order.map(run));
				hits.push(...results.map(r=>r.results.length));
			}
			const before = scans;
			await tools.workspace();
			await run('证明');
			const pending = ['证明','公式'].map(run);
			active = false;
			const stopped = await Promise.all(pending);
			return {hits, before, fresh:scans-before, expired:stopped.filter(r=>r.ok===false).length};
		} finally {
			SearchService.prototype.search = original;
		}
	};
	const extra = RELEASED ? undefined : {
		doubleHits,
		reversed:await reversed(),
		batch:await turn(0,'batch'),
		limit:await turn(0,'loop'),
	};
	return {serial,shared,isolated,pair,trials,extra};
}
window.replay = run();
