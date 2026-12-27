// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { scopes, names, blank, type Layer, type Note, type AgentPreferences } from './RinspaceAgentPreferencesModel';
export function PreferenceEditor({ preferences }: { preferences: AgentPreferences }) {
	const [layer, select] = useState<Layer>('project');
	const [notice, show] = useState('');
	const [text, setText] = useState(preferences.get(layer).text);
	const note = preferences.get(layer);
	const save = (value: Note) => {
		if (value.text.split('\n').some(line => line.trim() && !/^[^=\n]+\s*=\s*\S/.test(line.trim()))) {
			show('每行填写一个名称和含义，用等号分隔。'); return;
		}
		const error = preferences.write(layer, value);
		if (!error) setText(value.text);
		show(error || (value.text ? value.enabled ? '已保存，下条指令生效。' : '已停用。' : '已删除。'));
	};
	const { conflicts, refs } = preferences.resolve();
	return <details>
		<summary>偏好和术语 · {refs.length} 个来源</summary>
		<select aria-label="偏好范围" value={layer} onChange={e => {
			const next = e.target.value as Layer;
			select(next); setText(preferences.get(next).text); show('');
		}}>
			{scopes.map(s => <option key={s} value={s}>{names[s]}</option>)}
		</select>
		<textarea aria-label={names[layer]} placeholder="紧空间 = 每个开覆盖有有限子覆盖的空间"
			rows={3} value={text} onChange={e => setText(e.target.value)} />
		<button type="button" onClick={() => save({ text, enabled: true })}>保存</button>
		{note.text && <>
			<button type="button" onClick={() => save({ ...note, enabled: !note.enabled })}>{note.enabled ? '停用' : '启用'}</button>
			<button type="button" onClick={() => save(blank())}>删除</button>
		</>}
		<small>保存在本机。启用项作为资料随下条指令发送，优先使用会话和作品约定。</small>
		{conflicts.map((line, i) => <div key={i}>{line}</div>)}
		{refs.map(ref => <p key={ref.path}>{ref.path} · {ref.text}</p>)}
		{notice && <small role="status">{notice}</small>}
	</details>;
}
