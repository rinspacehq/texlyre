// SPDX-License-Identifier: AGPL-3.0-or-later
import { fireEvent, render, screen } from '@testing-library/react';
import { SettingsSearch } from '@extras/agents/rinspace/RinspaceSettings';

test.each(['权限', '审批', 'permissions'])('focus settings via %s without invoking an action', term => {
	const clear = jest.fn();
	render(<div>
		<SettingsSearch/>
		<button onClick={clear}>清除索引</button>
		<details><summary>本地工具权限</summary></details>
		<button hidden onClick={clear}>不可用</button>
	</div>);
	const box = screen.getByRole('searchbox');
	box.focus();
	fireEvent.change(box, { target: { value: 'empty-result' } });
	expect(screen.getByRole('status').textContent).toContain('没有匹配');
	fireEvent.change(box, { target: { value: term } });
	fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
	expect(document.activeElement).toBe(box);
	fireEvent.keyDown(box, { key: 'Enter' });
	expect(document.activeElement).toBe(screen.getByText('本地工具权限'));
	expect(screen.getByText('本地工具权限').closest('details')?.open).toBe(true);
	fireEvent.change(box, { target: { value: 'index' } });
	fireEvent.keyDown(box, { key: 'Enter' });
	expect(document.activeElement).toBe(screen.getByText('清除索引'));
	expect(clear).not.toHaveBeenCalled();
	fireEvent.keyDown(box, { key: 'Escape' });
	expect(screen.getByText('不可用').hidden).toBe(true);
	expect((box as HTMLInputElement).value).toBe('');
});
