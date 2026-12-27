// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { byteSize, splitPrompt, withReferences } from './RinspaceAgentPrompt';
import type { FollowUp, QueueAction } from './RinspaceAgentOutbox';

const modes = { ask: '提问', plan: '规划', edit: '编辑' };

export function AgentQueue({ items, live, revise, retrieve, check }: {
	items: readonly FollowUp[];
	live: boolean;
	revise: (item: FollowUp, action: QueueAction) => boolean;
	retrieve: (item: FollowUp) => void;
	check?: (item: FollowUp) => Promise<string>;
}) {
	const [editing, setEditing] = useState<{ id: string; text: string }>();
	const [notice, setNotice] = useState('');
	if (!items.length && !editing && !notice) return null;
	const list = items.slice().sort((a, b) => Number(a.kind === 'queue') - Number(b.kind === 'queue'));
	const update = (item: FollowUp, action: QueueAction) => {
		if (!revise(item, action)) { setNotice('这条消息已开始处理。'); return; }
		setNotice('');
		if (editing?.id === item.id) setEditing(undefined);
	};
	return <div className="lin-queue" aria-label={live ? '待处理消息' : '待恢复消息'}>
		{list.map(item => {
			const { text, refs } = splitPrompt(item.input);
			const siblings = list.filter(m => m.kind === item.kind && m.runId === item.runId && !m.operationId);
			const label = item.operationId ? '回执待核对' : !live ? '未发送' : item.kind === 'steer' ? '下一步补充' : '排队';
			return <div className="lin-pending" key={item.id}>
				<span title={text}>{label}{item.mode && ' · ' + modes[item.mode]} · {text}{!!refs.length && ' · ' + refs.length + ' 项引用'}</span>
				{editing?.id === item.id ? <div className="lin-queue-edit">
					<textarea aria-label="编辑待发消息" autoFocus value={editing.text}
						onChange={event => setEditing({ id: item.id, text: event.target.value })} />
					<button type="button" disabled={!editing.text.trim() || byteSize(withReferences(editing.text, refs)) > 65536}
						onClick={() => update(item, { text: editing.text })}>保存</button>
					<button type="button" onClick={() => setEditing(undefined)}>取消</button>
				</div> : <>
					{!item.operationId && <>
						{siblings.length > 1 && <>
							<button type="button" aria-label="上移" disabled={siblings[0] === item} onClick={() => update(item, 'earlier')}>↑</button>
							<button type="button" aria-label="下移" disabled={siblings.at(-1) === item} onClick={() => update(item, 'later')}>↓</button>
						</>}
						{live && item.kind === 'queue' && <button type="button" onClick={() => update(item, 'steer')}>改为补充</button>}
						<button type="button" onClick={() => setEditing({ id: item.id, text })}>修改</button>
						<button type="button" onClick={() => retrieve(item)}>{live ? '取回' : '取回草稿'}</button>
					</>}
					{item.operationId && check && <button type="button" onClick={() => {
						setNotice('正在核对回执');
						void check(item).then(setNotice).catch(() => setNotice('回执暂时无法读取，未重新发送。'));
					}}>核对回执</button>}
					<button type="button" onClick={() => update(item, 'remove')}>移除</button>
				</>}
			</div>;
		})}
		{editing && !list.some(item => item.id === editing.id) && <div className="lin-pending">
			<span>原消息已离队，修改未发送</span><textarea readOnly aria-label="未发送的改动" value={editing.text} />
			<button type="button" onClick={() => setEditing(undefined)}>关闭</button>
		</div>}
		{notice && <small role="status">{notice}</small>}
	</div>;
}
