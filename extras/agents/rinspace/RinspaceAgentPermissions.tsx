// SPDX-License-Identifier: AGPL-3.0-or-later
import {useState} from 'react';
import { type AgentPermissions } from './RinspaceAgentPermissionsModel';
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
