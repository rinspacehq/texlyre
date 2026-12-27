// SPDX-License-Identifier: AGPL-3.0-or-later
import type { SourceMapService } from '@/types/sourceMap';

type Maps = SourceMapService & { addListener(listener: () => void): () => void };
export type Preview = {
	pdf?: Uint8Array;
	reverse?: (page: number, x: number, y: number) => { file: string; line: number } | undefined;
	locate?: (file: string, line: number) => { page: number; file: string; line: number } | undefined;
	dispose: () => void;
};

// Only a map published during this compilation can be paired with its output.
// Typst invalidates synchronously and replaces the map from a worker later.
export function watchMap(service: Maps) {
	let changed = false, ready = false, expired = false;
	const remove = service.addListener(() => {
		if (ready) expired = true;
		changed = true;
		ready = service.isAvailable();
	});
	return {
		dispose: () => { expired = true; remove(); },
		reverse: (active: () => boolean) => (page: number, x: number, y: number) => {
			if (expired || !ready || !active() || !service.isAvailable()) return;
			const origin = service.reverse(page, x, y);
			if (!origin || !Number.isSafeInteger(origin.line) || origin.line < 1 ||
				service.forward(origin.file, origin.line)?.page !== page) return;
			return { file: origin.file, line: origin.line };
		},
		bind: (entry: string, isActive: () => boolean) => {
			const published = changed;
			return (path: string, line: number) => {
				if (!published || expired || !ready || !isActive() || !service.isAvailable()) return;
				const main = service.getMainFilePath?.()?.replace(/^\/+/, '');
				const root = entry.replace(/^\/+/, '');
				if (main && main !== root) return;
				const point = service.forward(path, line);
				if (!point || !Number.isSafeInteger(point.page) || point.page < 1) return;
				for (const rect of point.rects.slice(0, 8)) {
					const origin = service.reverse(point.page, rect.x + rect.width / 2, rect.y + rect.height / 2);
					if (!origin || !Number.isSafeInteger(origin.line) || origin.line < 1) continue;
					const file = origin.file.replace(/^\.?\//, '');
					if (file !== path && root.replace(/[^/]+$/, '') + file !== path) continue;
					return { page: point.page, file: path, line: origin.line };
				}
			};
		},
	};
}

export async function observeMaps(source: string) {
	try {
		if (source === 'latex') return watchMap((await import('@/services/LaTeXSourceMapService')).latexSourceMapService);
		if (source === 'typst') return watchMap((await import('@/services/TypstSourceMapService')).typstSourceMapService);
	} catch { /* Optional map support must never block a build. */ }
}
