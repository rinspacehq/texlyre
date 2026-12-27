// SPDX-License-Identifier: AGPL-3.0-or-later
import { availableProfiles, privateCatalog, privateAnswerMatches, type PrivateProfile } from '@extras/agents/rinspace/RinspacePrivateProfile';

const light: PrivateProfile = { name: 'check-local', purpose: 'check', price: 0, private: true, maxBytes: 256 };
const writer: PrivateProfile = { ...light, name: 'writer', purpose: 'write', maxBytes: 512 };
const profiles = [light, writer];
const all = profiles.map(p => p.name);

test('private catalog refuses ambiguous, paid and unsupported entries', () => {
	expect(privateCatalog(profiles)).toBe(true);
	for (const bad of [{ ...light, name: writer.name }, { ...light, maxBytes: 3 }, { ...light, price: 1 },
		{ ...light, private: false }, { ...light, purpose: 'images' }, null]) {
		expect(privateCatalog([writer, bad])).toBe(false);
	}
});

test('private model consent, capacity, purpose and lock all apply independently', () => {
	expect(availableProfiles(profiles, [], '', 'check', '例')).toEqual([]);
	expect(availableProfiles(profiles, all, '', 'write', '例')).toEqual([writer]);
	expect(availableProfiles(profiles, all, '', 'check', '例'.repeat(86))).toEqual([writer]);
	expect(availableProfiles(profiles, all, light.name, 'check', '例'.repeat(86))).toEqual([]);
	expect(availableProfiles(profiles, all, light.name, 'write', '例')).toEqual([]);
	expect(availableProfiles(profiles, all, '', 'image', '例')).toEqual([]);
});

test('unexpected routing decisions and unconfirmed fallback never enter the output', () => {
	const reply = { model: writer.name, reason: 'capacity', text: '检查完毕' };
	expect(privateAnswerMatches(profiles, '', 'check', reply)).toBe(true);
	expect(privateAnswerMatches(profiles, '', 'write', reply)).toBe(false);
	expect(privateAnswerMatches(profiles, writer.name, 'check', reply)).toBe(false);
	expect(privateAnswerMatches(profiles, writer.name, 'check', { ...reply, reason: 'locked' })).toBe(true);
	expect(privateAnswerMatches(profiles, light.name, 'check', { ...reply, reason: 'locked' })).toBe(false);
	expect(privateAnswerMatches([light], '', 'check', reply)).toBe(false);
});
