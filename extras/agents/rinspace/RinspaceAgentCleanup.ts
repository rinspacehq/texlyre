// SPDX-License-Identifier: AGPL-3.0-or-later
// Purge only this actor and work. Never call Storage.clear or delete a pending
// payment record, unsent instruction or unreviewed inverse edit as a side effect.
export function projectKeys(store: Storage,actor:string,project:string,work?:string) {
	const scope='lin:'+JSON.stringify([actor,project]);
	const statePrefix='rinspace-agent:'+encodeURIComponent(actor)+':';
	const keys:string[]=[];
	for(let i=0;i<store.length;i++){
		const key=store.key(i);
		if(!key)continue;
		const tabs='lin:tabs:'+JSON.stringify([actor])+':';
		if(work && key.startsWith(tabs)){
			try{
				const parts=JSON.parse(key.slice(tabs.length));
				if(Array.isArray(parts)&&parts.length===2&&parts[0]===work)keys.push(key);
			}catch{/* retain unknown keys */}
			continue;
		}
		// Clearing content must never opt this project into more access.
		if(key.startsWith(scope+':') && /:(connections|quiet|related|disabled|review-mode)$/.test(key))continue;
		if(key.startsWith(scope+':')||key==='lin:preferences:'+JSON.stringify([actor,project])){
			keys.push(key);continue;
		}
		if(!key.startsWith(statePrefix))continue;
		try{
			const value=decodeURIComponent(key.slice(statePrefix.length));
			if(value===project){keys.push(key);continue;}
			const fork=JSON.parse(value);
			if(Array.isArray(fork)&&fork.length===3&&fork[0]===project&&fork[1]==='fork')keys.push(key);
		}catch{/* retain unknown keys */}
	}
	return keys;
}
export function clearLocal(actor:string,project:string,work?:string) {
	try{
		const stores=[sessionStorage,localStorage].map(store=>({store,keys:projectKeys(store,actor,project,work)}));
		for(const {store,keys} of stores)for(const key of keys){
			if(!key.endsWith(':outbox')&&!key.endsWith(':reviews')&&!key.endsWith(':pending-checks'))continue;
			const items=JSON.parse(store.getItem(key)??'[]');
			if(!Array.isArray(items)||items.length)return '仍有未发送指令或未核对的改动、审批或账单，请先处理。';
		}
		for(const {store,keys} of stores)for(const key of keys)store.removeItem(key);
		return '';
	}catch{return '无法完整清理本机数据。';}
}
