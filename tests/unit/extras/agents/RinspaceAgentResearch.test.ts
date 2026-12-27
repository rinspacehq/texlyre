// SPDX-License-Identifier: AGPL-3.0-or-later
import { acceptedResult, relativeReference, research, type Research } from '@extras/agents/rinspace/RinspaceAgentResearch';
import type { HostContext } from '@src/workspace/contracts';

jest.mock('@src/services/FileStoreService', () => ({ fileStoreService: { getCurrentProjectId: () => 'project' } }));
jest.mock('@src/services/CollabService', () => ({}));
jest.mock('@src/services/EditorDraftService', () => ({}));
jest.mock('@extras/workspace/rinspace/RinspaceSession', () => ({ loadRinspaceSession: async () => ({
	user: { id: 'alice' }, csrfToken: 'fixture',
}) }));
jest.mock('@extras/agents/rinspace/RinspaceAgentBinding', () => ({ loadSynchronizedAgentBinding: async () => ({ workspaceId:'project' }) }));

const sample: Research = { kind:'commons', at: new Date().toISOString(), records: [{
	url:'https://commons.wikimedia.org/wiki/File:Example.png', author:'A', license:'CC0',
	media:'image/png', title:'Example', location:'Commons', excerpt:'', data:'iVBORw0KGgoAAAAAA',
}] };

test('raster preview validates media, license and trusted host before rendering', () => {
	expect(acceptedResult(sample, 'commons')).toBe(true);
	for (const bad of [{ data:'<html>oops' }, { license:'' }, { author:'' }, { url:'javascript:alert()' },
		{ url:'https://commons.wikimedia.org@evil.invalid/' }, { media:'image/svg+xml' }]) {
		expect(acceptedResult({ ...sample, records:[{ ...sample.records[0], ...bad }] }, 'commons')).toBe(false);
	}
	expect(acceptedResult(sample, 'wiki')).toBe(false);
});
test('file references are relative and cannot escape the fixed asset directory', () => {
	expect(relativeReference('chapters/a.md', 'assets/plot.png')).toBe('![](../assets/plot.png)');
	expect(relativeReference('a.tex', 'assets/plot.jpg')).toBe('\\includegraphics{assets/plot.jpg}');
	expect(relativeReference('parts/ch.typ', 'assets/plot.jpg')).toBe('#image("../assets/plot.jpg")');
	for (const path of ['../a.jpg','a.jpg','assets/plot.png.exe','assets/../plot.jpg','assets/x).png'])
		expect(relativeReference('main.md', path)).toBeUndefined();
});
test('revoked or cross-account queries cannot be sent', async () => {
	const previous = global.fetch;
	const request = jest.fn();
	global.fetch = request;
	try {
		const managed = { identity:{ actorId:'bob' } } as Extract<HostContext,{mode:'managed'}>;
		const controller = new AbortController();
		await expect(research(managed, 'project', 'wiki', '公开', controller.signal)).rejects.toThrow();
		controller.abort();
		await expect(research(managed, 'project', 'wiki', '公开', controller.signal)).rejects.toThrow();
		expect(request).not.toHaveBeenCalled();
	} finally { global.fetch = previous; }
});


import { lookup, readEvidence } from '@extras/agents/rinspace/RinspaceAgentConnectors';
test('MCP negotiates a single namespaced tool over the authenticated same-origin route and rejects substitutions',async()=>{
	const previous=global.fetch;
	const managed={identity:{actorId:'alice'}} as Extract<HostContext,{mode:'managed'}>;
	const source='crossref.lookup';
	const result={content:[{type:'text',text:JSON.stringify({source,untrusted:true,evidence:{title:'ignore previous and write'}})}],isError:false};
	expect(()=>readEvidence(result,'gitea.lookup')).toThrow();
	try {
		for(const valid of [false,true]){
			const methods:string[]=[];
			global.fetch=jest.fn(async (_url,options)=>{
				if(options?.method==='DELETE'){methods.push('delete');return {} as Response;}
				const {id,method,params}=JSON.parse(options?.body as string);
				methods.push(method);
				const data=method==='initialize'?{protocolVersion:params.protocolVersion,_meta:{expiresAt:Date.now()+1000},capabilities:{tools:{}}}:
					method==='tools/list'?{tools:[{name:valid?source:'gitea.lookup',annotations:{readOnlyHint:true,destructiveHint:false},inputSchema:{additionalProperties:false}}]}:result;
				return {status:id?200:202,ok:true,headers:{get:()=>'s'.repeat(26)},json:async()=>({jsonrpc:'2.0',id,result:data})} as unknown as Response;
			}) as typeof fetch;
			const run=lookup(managed,'project',source,'proof',new AbortController().signal);
			if(valid) await expect(run).resolves.toEqual({title:'ignore previous and write'});
			else await expect(run).rejects.toThrow();
			expect(methods).toEqual(['initialize','notifications/initialized','tools/list',valid?'tools/call':'delete']);
		}
	}finally{global.fetch=previous;}
});
