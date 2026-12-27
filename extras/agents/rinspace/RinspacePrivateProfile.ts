// SPDX-License-Identifier: AGPL-3.0-or-later
import { byteSize } from './RinspaceAgentPrompt';

export type PrivateProfile = {
	name: string;
	purpose: 'write' | 'check';
	maxBytes: number;
	price: 0;
	private: true;
};

export function privateCatalog(items: unknown): items is PrivateProfile[] {
	return Array.isArray(items) && items.length > 0 && items.length <= 12 &&
		items.every(item => item?.private === true && item.price === 0 &&
			typeof item.name === 'string' && /^[a-z][a-z0-9._-]{1,48}$/.test(item.name) &&
			(item.purpose === 'check' || item.purpose === 'write') &&
			Number.isSafeInteger(item.maxBytes) && item.maxBytes >= 256 && item.maxBytes <= 65536) &&
		new Set(items.map(item => item.name)).size === items.length;
}

// These are suggestions only. The gateway rechecks the current authorization
// list and can refuse a request if a profile changed after selection.
export function availableProfiles(
	items: PrivateProfile[], names: string[], lock: string, purpose: string, text: string,
) {
	if (!privateCatalog(items) || (purpose !== 'write' && purpose !== 'check')) return [];
	const size = byteSize(text);
	return items.filter(m => names.includes(m.name) && (!lock || m.name === lock) &&
		(m.purpose === 'write' || purpose === 'check') && m.maxBytes >= size);
}

export function privateAnswerMatches(
	profiles: PrivateProfile[], lock: string, purpose: string, answer: unknown,
) {
	if (!answer || typeof answer !== 'object') return false;
	const { model, text, reason } = answer as Record<string, unknown>;
	const profile = profiles.find(p => p.name === model);
	if (!profile || typeof text !== 'string' || !text.trim() || byteSize(text) > 48000) return false;
	return lock ? model === lock && reason === 'locked'
		: reason === (purpose === profile.purpose ? 'matching' : 'capacity');
}
