// SPDX-License-Identifier: AGPL-3.0-or-later
import mobile from '@extras/themes/texlyre_mobile/TeXlyreMobileTheme';

jest.mock('@/i18n', () => ({ t: (key: string) => key }));

test('the first transition from desktop to mobile shows the editor when the project is already open', () => {
	window.location.hash = '#project';
	localStorage.setItem('texlyre-current-user', 'test');
	localStorage.removeItem('texlyre-mobile-view');
	try {
		mobile.applyTheme('light');
		mobile.applyLayout();
		expect(document.body.classList.contains('mobile-view-editor')).toBe(true);
		expect(document.querySelector('.mobile-nav-button.active')?.getAttribute('data-view')).toBe('editor');
	} finally {
		mobile.cleanup?.();
		window.location.hash = '';
		localStorage.clear();
	}
});
