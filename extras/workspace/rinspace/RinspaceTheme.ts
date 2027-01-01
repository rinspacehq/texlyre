// SPDX-License-Identifier: AGPL-3.0-or-later
import type { WorkspaceExtensions } from '@/workspace/contracts';

import { appLaunch, appWriterMedia } from './RinspaceAppEntry';
import { isRinspaceAccountRoute } from './RinspaceRoutePolicy';

type Preference = 'light' | 'dark' | 'system';
const storageKey = 'rinspace-theme-v2';
const changedEvent = 'rinspace-theme-changed';
let sessionPreference: Preference | undefined;

export const rinspaceTheme: NonNullable<WorkspaceExtensions['theme']> = {
	getResponsiveThemeId() {
		if (!isRinspaceAccountRoute(window.location.search, window.location.origin)) return undefined;
		if (window.innerWidth < 760) return 'texlyre-mobile-theme';
		if (window === window.top && 'ReactNativeWebView' in window && window.matchMedia?.(appWriterMedia).matches) {
			const query = new URLSearchParams(window.location.search);
			const coordinate = [query.get('owner'), query.get('repository')].join('/');
			if (appLaunch(window.location, coordinate)) return 'texlyre-mobile-theme';
		}
		return undefined;
	},
	getPreference() {
		if (window.location.origin !== 'https://rinspace.com') return undefined;
		if (sessionPreference) return sessionPreference;
		try {
			const stored = localStorage.getItem(storageKey);
			if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
			const legacy = localStorage.getItem('rinspace-inner-color-scheme');
			if (legacy === 'light' || legacy === 'dark') {
				try { localStorage.setItem(storageKey, legacy); } catch { sessionPreference = legacy; }
				return legacy;
			}
		} catch { /* Restricted storage still permits system mode. */ }
		return 'system';
	},
	setPreference(preference) {
		if (window.location.origin !== 'https://rinspace.com') return;
		try {
			localStorage.setItem(storageKey, preference);
			sessionPreference = undefined;
		} catch { sessionPreference = preference; }
		window.dispatchEvent(new Event(changedEvent));
	},
	subscribe(listener) {
		if (window.location.origin !== 'https://rinspace.com') return () => {};
		const onStorage = (event: StorageEvent) => {
			if (event.key !== storageKey && event.key !== null) return;
			sessionPreference = undefined;
			listener();
		};
		window.addEventListener('storage', onStorage);
		window.addEventListener('pageshow', listener);
		window.addEventListener('resize', listener);
		window.addEventListener('focus', listener);
		window.addEventListener(changedEvent, listener);
		return () => {
			window.removeEventListener('storage', onStorage);
			window.removeEventListener('pageshow', listener);
			window.removeEventListener('resize', listener);
			window.removeEventListener('focus', listener);
			window.removeEventListener(changedEvent, listener);
		};
	},
};
