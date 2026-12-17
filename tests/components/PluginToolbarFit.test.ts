// SPDX-License-Identifier: AGPL-3.0-or-later
import { hiddenToolbarItems } from '@/components/common/toolbarFit';
import type { ToolbarEntry } from '@/components/common/PluginToolbar';

const item = (key: string) => ({ key, label: key });
const groups = [
	['bold', 'italic', 'strike', 'hr'], ['h1', 'h2', 'h3'],
	['bullet', 'ordered', 'task'], ['mathInline', 'mathBlock'],
	['code', 'codeBlock'], ['link', 'quote'], ['image', 'table'],
].map(group => group.map(item));
const tail: ToolbarEntry[] = [{ type: 'space' }, item('undo'), item('redo'), { type: 'split' }, item('fullscreen')];
const priority = ['bold', 'italic', 'h2', 'h3', 'bullet', 'link'];
const compact = { button: 22, separator: 5, gap: 1 };
const phone = { button: 32, separator: 5, gap: 2 };

it('fits all commands exactly without charging space for an absent overflow button', () => {
	expect(hiddenToolbarItems(groups, tail, { ...compact, available: 525 }, priority).size).toBe(0);
	expect(hiddenToolbarItems(groups, tail, { ...compact, available: 524 }, priority).size).toBeGreaterThan(0);
});

it.each([[386, 6], [316, 4]])('keeps frequent commands at %ipx', (available, expected) => {
	const hidden = hiddenToolbarItems(groups, tail, { ...phone, available }, priority);
	for (const key of priority.slice(0, expected)) expect(hidden.has(key)).toBe(false);
	expect(hidden.has('table')).toBe(true);
	expect(hidden.has('undo')).toBe(false);
});

it('keeps protected groups ahead of ordinary groups without splitting them', () => {
	const hidden = hiddenToolbarItems(groups, tail, { ...compact, available: 155 }, [], 1);
	expect(hidden.has('bold')).toBe(true);
	expect(hidden.has('image')).toBe(false);
	expect(hidden.has('table')).toBe(false);
});
