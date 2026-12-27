// SPDX-License-Identifier: AGPL-3.0-or-later
import {sensitiveData} from './RinspaceAgentPrivacy';
import {pathIsPrivate} from './RinspaceAgentFiles';

const local=['compile_project','apply_project_patch','create_project_file','rename_project_file','delete_project_file','create_git_commit'];
type Grant={operation:string;target:string;expires:number};
export class AgentPermissions {
	private readonly key:string;
	private grants:Grant[]=[];
	guarded=false;
	constructor(scope:string){
		this.key=scope+':review-mode';
		try{this.guarded=localStorage.getItem(this.key)==='on';}catch{/* current session only */}
	}
	set(value:boolean){
		this.guarded=value;this.grants=[];
		try{localStorage.setItem(this.key,value?'on':'off');}catch{/* current session only */}
	}
	list(){
		this.grants=this.grants.filter(g=>g.expires>Date.now());
		return this.grants.slice();
	}
	revoke(grant:Grant){this.grants=this.grants.filter(g=>g!==grant);}
	clear(){this.grants=[];}
	target(name:string,input:unknown){
		if(name==='compile_project')return '本项目内部编译器';
		const path=(input as {path?:unknown})?.path;
		if(name!=='apply_project_patch'||typeof path!=='string'||!path||path.length>512||
			pathIsPrivate(path)||path.split('/').some(p=>!p||p.startsWith('.'))||
			path.includes('\\')||path==='rinspace.yaml'||sensitiveData(path))return;
		return path;
	}
	remember(name:string,input:unknown){
		const target=this.target(name,input);
		if(!target||!this.guarded)return false;
		this.grants=[...this.list().filter(g=>g.operation!==name||g.target!==target),
			{operation:name,target,expires:Date.now()+600000}].slice(-32);
		return true;
	}
	requires(name:string,input:unknown){
		if(name==='push_git_commits')return true;
		if(!this.guarded||!local.includes(name))return false;
		const target=this.target(name,input);
		return !target||!this.list().some(g=>g.operation===name&&g.target===target);
	}
}
