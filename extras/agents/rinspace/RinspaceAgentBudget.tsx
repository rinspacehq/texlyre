// SPDX-License-Identifier: AGPL-3.0-or-later
import type { RinspaceAgentConfig } from './RinspaceAgentRuntime';

export function taskCeiling(config: RinspaceAgentConfig, text: string) {
	if (!text || !config.capabilities?.canLimit) return config.maxGoodness;
	const value = Number(text);
	return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(value) && value <= config.maxGoodness ? value : undefined;
}

export function AgentBudget({ config, limit, change, locked }: {
	config: RinspaceAgentConfig; limit: string; change: (value: string) => void; locked: boolean;
}) {
	const caps = config.capabilities;
	const rate = (n: number) => (n / (caps?.scale || 1)).toLocaleString('zh-CN', { maximumFractionDigits: 10 });
	return <>
		<span>每次任务最多 {config.maxIterations} 回合 · {config.maxGoodness} 善功</span>
		{caps && <>
			<span>每次请求最多 {caps.contextBytes / 1048576} MiB · 最多输出 {config.maxOutputTokens} token</span>
			<span>支持文本和工具 · {caps.vision ? '此编辑器未开启图片输入' : '不支持图片输入'}</span>
			<span>每百万 token · 输入 {rate(caps.input)} · 缓存命中 {rate(caps.cached)} · 输出 {rate(caps.output)} 善功</span>
			{caps.canLimit && !locked && <label>任务上限
				<input type="text" inputMode="numeric" maxLength={13} value={limit}
					placeholder={String(config.maxGoodness)} onChange={e => change(e.target.value)}
					aria-invalid={taskCeiling(config, limit) === undefined} /> 善功
			</label>}
			{caps.canLimit && !locked && taskCeiling(config, limit) === undefined &&
				<small role="alert">上限为 1 至 {config.maxGoodness} 的整数。</small>}
		</>}
	</>;
}
