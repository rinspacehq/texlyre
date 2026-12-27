// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitive, privateNotice } from './RinspaceAgentPrivacy';
import { useState } from 'react';
import { byteSize, type Reference } from './RinspaceAgentPrompt';

const scopes = ['personal', 'project', 'session'] as const;
type Layer = typeof scopes[number];
const names = { personal: '个人偏好', project: '作品术语', session: '本次会话' };
type Note = { text: string; enabled: boolean };
const blank = (): Note => ({ text: '', enabled: true });
const empty = () => ({ personal: blank(), project: blank(), session: blank() });

export class AgentPreferences {
	private readonly notes = empty();
	private readonly keys: Record<Layer, string>;
	constructor(actor: string, project: string, scope: string) {
		this.keys = {
			personal: 'lin:preferences:' + JSON.stringify([actor]),
			project: 'lin:preferences:' + JSON.stringify([actor, project]),
			session: scope + ':facts',
		};
		this.reload();
	}
	private store(layer: Layer) { return layer === 'session' ? sessionStorage : localStorage; }
	reload() {
		for (const layer of scopes) {
			this.notes[layer] = blank();
			try {
				const note = JSON.parse(this.store(layer).getItem(this.keys[layer]) || 'null');
				if (note && typeof note.enabled === 'boolean' && typeof note.text === 'string' &&
					!sensitive(note.text) && byteSize(note.text) <= 3072) this.notes[layer] = { enabled: note.enabled, text: note.text };
			} catch { /* Invalid or unavailable local data cannot become instructions. */ }
		}
	}
	get(layer: Layer) { return this.notes[layer]; }
	write(layer: Layer, value: Note) {
		if (sensitive(value.text)) return privateNotice;
		if (byteSize(value.text) > 3072) return '每项最多 3 KiB。';
		try {
			const store = this.store(layer);
			if (value.text) store.setItem(this.keys[layer], JSON.stringify(value));
			else store.removeItem(this.keys[layer]);
			this.notes[layer] = value.text ? { ...value } : blank();
		} catch { return '浏览器无法保存这项偏好。'; }
	}
	resolve(path: Reference[] = []) {
		const facts = new Map<string, { source: string; text: string }>();
		const conflicts: string[] = [];
		const notes = (layer: Layer) => this.notes[layer].enabled ? [{ path: names[layer], text: this.notes[layer].text }] : [];
		for (const source of [...notes('personal'), ...notes('project'), ...path, ...notes('session')]) {
			for (const line of (source.text ?? '').split('\n')) {
				const [name, ...rest] = line.split('=');
				const key = name.trim(), text = rest.join('=').trim();
				if (!key || !text) continue;
				const old = facts.get(key);
				if (old && old.text !== text) conflicts.push(key + ' · ' + source.path + ' 覆盖 ' + old.source);
				facts.set(key, { source:source.path, text });
			}
		}
		const grouped = new Map<string, string[]>();
		for (const [key, { source, text }] of facts) {
			const lines = grouped.get(source) ?? [];
			lines.push(key + ' = ' + text);
			grouped.set(source, lines);
		}
		const refs: Reference[] = Array.from(grouped, ([path, lines]) => ({ path, text: lines.join('\n') }));
		return { refs, conflicts };
	}
	references = () => {
		this.reload();
		return this.resolve().refs;
	};
}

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
