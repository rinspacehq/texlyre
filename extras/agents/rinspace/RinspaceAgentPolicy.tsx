// SPDX-License-Identifier: AGPL-3.0-or-later
import { useSyncExternalStore } from 'react';
import { labels, checks, type PolicyJournal } from './RinspaceAgentPolicyModel';
export function PolicyLog({ journal }:{journal:PolicyJournal}) {
	const events = useSyncExternalStore(journal.subscribe,journal.list);
	return <details>
		<summary>本次校验 · {events.length}</summary>
		<small>项目文件不能注册脚本。仅记录事件编号和结果。</small>
		{events.slice().reverse().map(e=><div key={e.number}>#{e.number} · 指令 {e.turn} · {labels[e.phase]} · {checks[e.rule]}</div>)}
	</details>;
}
