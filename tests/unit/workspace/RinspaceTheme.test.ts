/**
 * @jest-environment-options {"url":"https://rinspace.com/editor/"}
 */
// SPDX-License-Identifier: AGPL-3.0-or-later
import { rinspaceTheme } from '@extras/workspace/rinspace/RinspaceTheme';

beforeEach(() => { localStorage.clear(); jest.restoreAllMocks(); });

test('standard preference wins over legacy and legacy migrates only if needed', () => {
	expect(rinspaceTheme.getPreference()).toBe('system');
	localStorage.setItem('rinspace-inner-color-scheme', 'dark');
	expect(rinspaceTheme.getPreference()).toBe('dark');
	expect(localStorage.getItem('rinspace-theme-v2')).toBe('dark');
	localStorage.setItem('rinspace-theme-v2', 'system');
	expect(rinspaceTheme.getPreference()).toBe('system');
});

test('uses events instead of polling, and removes all listeners', () => {
	const listener = jest.fn();
	const stop = rinspaceTheme.subscribe(listener);
	rinspaceTheme.setPreference('dark');
	expect(listener).toHaveBeenCalledTimes(1);
	expect(localStorage.getItem('rinspace-theme-v2')).toBe('dark');
	window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
	expect(listener).toHaveBeenCalledTimes(1);
	window.dispatchEvent(new StorageEvent('storage', { key: 'rinspace-theme-v2' }));
	window.dispatchEvent(new Event('focus'));
	window.dispatchEvent(new Event('pageshow'));
	expect(listener).toHaveBeenCalledTimes(4);
	stop();
	window.dispatchEvent(new Event('focus'));
	expect(listener).toHaveBeenCalledTimes(4);
});

test('falls back to memory when persistence is blocked', () => {
	jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
	rinspaceTheme.setPreference('light');
	expect(rinspaceTheme.getPreference()).toBe('light');
});

test('a narrow managed viewport requests mobile layout and restores the desktop choice on resize', () => {
	const initial = window.innerWidth;
	const listener = jest.fn();
	const stop = rinspaceTheme.subscribe(listener);
	try {
		localStorage.setItem('texlyre-settings', JSON.stringify({ 'theme-plugin': 'texlyre-compact-theme' }));
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
		window.dispatchEvent(new Event('resize'));
		expect(listener).toHaveBeenCalledTimes(1);
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBe('texlyre-mobile-theme');
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
		window.dispatchEvent(new Event('resize'));
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBeUndefined();
		expect(JSON.parse(localStorage.getItem('texlyre-settings')!)['theme-plugin']).toBe('texlyre-compact-theme');
	} finally {
		stop();
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: initial });
	}
});

test('a short landscape viewport keeps mobile controls only for a validated app launch', () => {
	const initial = window.location.href;
	const width = window.innerWidth;
	const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia');
	const launch = '?mode=managed&owner=b&repository=42&ref=main&appWriter=aaaaaaaa-1234-4abc-8abc-ffffffffffff';
	const media = { matches: true };
	try {
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: 844 });
		Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => media });
		window.history.replaceState(null, '', launch);
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBeUndefined();
		Reflect.set(window, 'ReactNativeWebView', {});
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBe('texlyre-mobile-theme');
		window.history.replaceState(null, '', launch + '&ref=main');
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBeUndefined();
		window.history.replaceState(null, '', launch);
		media.matches = false;
		expect(rinspaceTheme.getResponsiveThemeId?.()).toBeUndefined();
	} finally {
		window.history.replaceState(null, '', initial);
		Reflect.deleteProperty(window, 'ReactNativeWebView');
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
		if (previous) Object.defineProperty(window, 'matchMedia', previous);
		else Reflect.deleteProperty(window, 'matchMedia');
	}
});
