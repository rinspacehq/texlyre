// SPDX-License-Identifier: AGPL-3.0-or-later
import type {inspectWorkspace} from './RinspaceAgentTools';
import {sha256} from './RinspaceAgentCommitScope';
type Snapshot=Awaited<ReturnType<typeof inspectWorkspace>>;
export type Node={path:string;id:string;line:number;digest:string;label:string;links:string[];cycle:boolean};
export type Page={version:string;nodes:Node[];formulas:Node[];incomplete:boolean};
export async function notebook(snapshot:Snapshot):Promise<Page>{
	const nodes:Node[]=[],formulas:Node[]=[];
	let incomplete=!!(snapshot.skipped||snapshot.unreadable);
	const files=[...snapshot.articles.values()].sort((a,b)=>a.path.localeCompare(b.path));
	for(const f of files){
		const heading=f.rows.find(r=>r.kind==='heading')??f.rows[0];
		const node={path:f.path,id:f.fileId,line:heading?.line??1,digest:f.contentSha256,
			label:(heading?.kind==='heading'?heading.text:f.path).slice(0,180),
			links:f.links,cycle:snapshot.cycles.includes(f.path)};
		nodes.push(node);
		for(const row of f.rows){
			if(!/\$|\\(?:begin\{(?:equation|align|gather)|\[|\(|frac|sum)|#equation\(/.test(row.text))continue;
			if(formulas.length===200){incomplete=true;break;}
			formulas.push({...node,line:row.line,links:[],label:row.text.slice(0,700)});
		}
	}
	nodes.sort((a,b)=>(snapshot.order.get(a.path)??Infinity)-(snapshot.order.get(b.path)??Infinity));
	const version=await sha256(JSON.stringify(nodes.map(n=>[n.path,n.digest,n.links])));
	return {nodes,formulas,version,incomplete};
}
