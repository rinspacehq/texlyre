// SPDX-License-Identifier: AGPL-3.0-or-later
import { useSyncExternalStore } from 'react';
import { phases, type AgentTrace } from './RinspaceAgentTrace';
import type { RinspaceAgentConfig } from './RinspaceAgentRuntime';
import type { RinspaceAgentBilling } from './RinspaceAgentBilling';

export function TracePanel({ trace, config, bill }: { trace: AgentTrace; config: RinspaceAgentConfig; bill: RinspaceAgentBilling | null }) {
	const spans = useSyncExternalStore(trace.subscribe, trace.list);
	const save = () => {
		const url = URL.createObjectURL(new Blob([trace.export(config, bill)], { type: 'application/json' }));
		const a = document.createElement('a');
		a.download = 'lin-diagnostics.json';
		a.href = url;
		a.click();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	};
	return <details className="lin-review">
		<summary>本次任务诊断</summary>
		<label><input type="checkbox" checked={trace.active} onChange={e => trace.setEnabled(e.target.checked)} /> 本地记录耗时</label>
		{trace.active && <>
			<button type="button" className="lin-copy" onClick={save}>导出脱敏数据</button>
			<button type="button" className="lin-copy" onClick={() => trace.clear()}>清除耗时</button>
			<small>仅本页的耗时、用量与结算统计。网关往返包含模型请求。</small>
			{spans.slice(-32).map(({ phase, ms, bytes }, i) =>
				<div key={i}>{phases[phase]} · {ms} ms {bytes !== undefined && ' · ' + bytes + ' B'}</div>)}
		</>}
	</details>;
}
