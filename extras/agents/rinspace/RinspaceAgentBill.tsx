// SPDX-License-Identifier: AGPL-3.0-or-later
import { formatAgentCny, type RinspaceAgentBilling } from './RinspaceAgentBilling';

export function RinspaceAgentBill({ bill, stale }: { bill: RinspaceAgentBilling | null; stale: boolean }) {
	if (!bill || (bill.turns.length === 0 && bill.pendingTurns === 0)) return null;
	const settled = bill.turns.length > 0;
	return <details className='rinspace-agent-billing'>
		<summary>{settled ? `已结算 ${bill.goodnessChargedSg} 善功 · ${bill.turns.length} 回合` : `${bill.pendingTurns} 回合正在结算`}{stale && settled ? ' · 更新失败，显示上次确认账单' : ''}</summary>
		{settled && <p>{bill.model} · {bill.providerPriceVersion}</p>}
		{settled && <p>提供商成本 {formatAgentCny(bill.providerCostCnyMicros)} · 善功收入 {formatAgentCny(bill.goodnessRevenueCnyMicros)} · 利润 {formatAgentCny(bill.profitCnyMicros)}</p>}
		{settled && bill.pendingTurns > 0 && <p>{bill.pendingTurns} 回合尚未结算，未计入以上金额</p>}
		{bill.turns.map((turn) => <details key={turn.operationId}>
			<summary>第 {turn.iteration} 回合 · {turn.goodnessChargedSg} 善功</summary>
			{turn.reservedSg !== undefined && <p>预留 {turn.reservedSg} · 实扣 {turn.goodnessChargedSg} · 返还 {turn.releasedSg} 善功</p>}
			<p>输入 {turn.inputTokens} · 缓存输入 {turn.cachedInputTokens} · 输出 {turn.outputTokens} token</p>
			<p>成本 {formatAgentCny(turn.providerCostCnyMicros)} · 收入 {formatAgentCny(turn.goodnessRevenueCnyMicros)} · 利润 {formatAgentCny(turn.profitCnyMicros)}</p>
			<p>回执 {turn.requestId}</p><p>SHA-256 {turn.receiptSha256}</p>
		</details>)}
	</details>;
}
