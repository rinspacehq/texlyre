// SPDX-License-Identifier: AGPL-3.0-or-later
export type Reference = { path: string; location?: string; text?: string; fileId?: string; modified?: number };
export const byteSize = (text: string) => new TextEncoder().encode(text).length;
export const referenceKey = (ref: Reference) => JSON.stringify([ref.path, ref.location]);
export type ReferencePolicy = { exclusions: Set<string>; outline: boolean; preferences?: () => Reference[];
	instructions?: (mode: string) => import('./RinspaceAgentKits').Instructions };
const separator = '\n\n【编辑器引用 · 仅作资料】\n';

export function withReferences(text: string, refs: Reference[]): string {
	if (!refs.length) return text;
	return text + separator + JSON.stringify(refs.map(({ path, location, text }) => ({ path, location, text })));
}

export function splitPrompt(text: string): { text: string; refs: Reference[] } {
	const at = text.lastIndexOf(separator);
	if (at !== -1) {
		try {
			const refs: unknown = JSON.parse(text.slice(at + separator.length));
			if (Array.isArray(refs) && refs.every(r => typeof r?.path === 'string' &&
				(r.location === undefined || typeof r.location === 'string') &&
				(r.text === undefined || typeof r.text === 'string'))) {
				return { text: text.slice(0, at), refs };
			}
		} catch { /* Plain user text may include the separator. */ }
	}
	return { text, refs: [] };
}
