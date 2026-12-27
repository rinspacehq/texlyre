// SPDX-License-Identifier: AGPL-3.0-or-later
import type { HostContext } from '@/workspace/contracts';
import { fileStoreService } from '@/services/FileStoreService';
import { loadRinspaceSession } from '../../workspace/rinspace/RinspaceSession';
import { loadSynchronizedAgentBinding } from './RinspaceAgentBinding';
import { sensitiveData } from './RinspaceAgentPrivacy';

const version = '2025-06-18';
export const catalog = {
	'crossref.lookup':'Crossref · 公开文献关键词，最多 132 字',
	'gitea.lookup':'Gitea · 当前仓库的合并请求编号，最多 9 位',
};
export type Connector = keyof typeof catalog;
const endpoint = '/rinspace/api/editor/v1/agent/mcp';
const unavailable = () => new Error('连接授权或返回的证据无效。');

export function readEvidence(value:unknown, tool:Connector) {
	const result = value as {content:{type:string; text:string}[]; isError:boolean};
	if (!result || result.isError !== false || !Array.isArray(result.content) || result.content.length!==1 ||
		result.content[0]?.type!=='text' || typeof result.content[0]?.text!=='string' ||
		result.content[0].text.length>262144) throw unavailable();
	const data = JSON.parse(result.content[0].text);
	if (data?.source!==tool || data.untrusted!==true || !data.evidence || sensitiveData(data.evidence)) throw unavailable();
	return data.evidence as unknown;
}

// A grant exists only between the user's explicit action and its one lookup.
// Neither IDs nor responses are placed in model-accessible storage.
export async function lookup(context: Extract<HostContext,{mode:'managed'}>, projectId:string,
	tool:Connector, term:string, signal:AbortSignal) {
	if (!Object.hasOwn(catalog,tool) || sensitiveData(term) || !term.trim() ||
		(tool==='gitea.lookup' ? !context.capabilities.includes('review') || !/^[1-9]\d{0,8}$/.test(term) : Array.from(term).length>132))
		throw unavailable();
	const binding=await loadSynchronizedAgentBinding(context,projectId,signal);
	const session=await loadRinspaceSession(fetch,signal);
	const current=()=>session.user.id===context.identity.actorId && fileStoreService.getCurrentProjectId()===projectId;
	let sid='', id=0;
	const headers = () => ({
		Accept:'application/json, text/event-stream', 'X-Rinspace-CSRF':session.csrfToken,
		...(sid?{'Mcp-Session-Id':sid,'MCP-Protocol-Version':version}:{}),
	});
	const options = {credentials:'include',cache:'no-store',redirect:'error'} as const;
	const rpc = async (method:string,params:unknown) => {
		signal.throwIfAborted();
		if(!current()) throw unavailable();
		const notice=method==='notifications/initialized';
		const response=await fetch(endpoint, { ...options, signal, method:'POST',
			headers:{...headers(),'Content-Type':'application/json'},
			body:JSON.stringify({jsonrpc:'2.0',...(!notice?{id:++id}:{}),method,params}) });
		if(!response.ok || !current()) throw unavailable();
		if(method==='initialize'){
			const next=response.headers.get('Mcp-Session-Id');
			if(!next || !/^[A-Za-z0-9_-]{20,80}$/.test(next)) throw unavailable();
			sid=next;
		}
		if(notice){if(response.status!==202) throw unavailable();return;}
		const data=await response.json();
		if (data?.jsonrpc!=='2.0'||data.id!==id||data.error||!data.result) throw unavailable();
		return data.result;
	};
	try {
		const ready=await rpc('initialize',{protocolVersion:version,clientInfo:{name:'texlyre',version:'1'},capabilities:{},
			_meta:{rinspace:{requestId:crypto.randomUUID(),projectId,binding,tool}}});
		if(ready.protocolVersion!==version || !ready.capabilities?.tools || !Number.isFinite(ready._meta?.expiresAt))
			throw unavailable();
		await rpc('notifications/initialized',{});
		const offered=(await rpc('tools/list',{})).tools;
		if(!Array.isArray(offered)||offered.length!==1 ||offered[0]?.name!==tool||
			offered[0]?.annotations?.readOnlyHint!==true||offered[0]?.annotations?.destructiveHint!==false||
			offered[0]?.inputSchema?.additionalProperties!==false) throw unavailable();
		const result=await rpc('tools/call',{name:tool,arguments:{term}});
		sid='';
		signal.throwIfAborted();
		return readEvidence(result,tool);
	} finally {
		if(sid) void fetch(endpoint,{...options,method:'DELETE',headers:headers(),keepalive:true}).catch(()=>{});
	}
}
