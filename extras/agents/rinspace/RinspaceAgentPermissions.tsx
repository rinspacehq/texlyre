// SPDX-License-Identifier: AGPL-3.0-or-later
import {useState} from 'react';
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

export function PermissionPanel({policy,disabled,project}:{policy:AgentPermissions;disabled:boolean;project:string}){
	const [,redraw]=useState(0);
	return <details>
		<summary>本地工具权限</summary>
		<small>琳 · {project} · 本机工作区</small>
		<p>只读操作无需确认。编辑时可修改项目文件、内部编译和本地提交。推送与外部查询逐次确认。</p>
		<label><input type="checkbox" checked={policy.guarded} disabled={disabled}
			onChange={e=>{policy.set(e.target.checked);redraw(n=>n+1);}}/>编辑、编译和提交前询问</label>
		{policy.list().map(g=><div key={g.operation+g.target}>{g.operation==='compile_project'?'编译':'修改'} · {g.target} ·
			{new Date(g.expires).toLocaleTimeString()} 到期
			<button type="button" onClick={()=>{policy.revoke(g);redraw(n=>n+1);}}>撤销许可</button>
		</div>)}
	</details>;
}
