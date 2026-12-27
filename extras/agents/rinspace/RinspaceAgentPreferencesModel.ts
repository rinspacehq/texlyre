// SPDX-License-Identifier: AGPL-3.0-or-later
import { sensitive, privateNotice } from './RinspaceAgentPrivacy';
import { byteSize, type Reference } from './RinspaceAgentPrompt';

export const scopes = ['personal', 'project', 'session'] as const;
export type Layer = typeof scopes[number];
export const names = { personal: '个人偏好', project: '作品术语', session: '本次会话' };
export type Note = { text: string; enabled: boolean };
export const blank = (): Note => ({ text: '', enabled: true });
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
