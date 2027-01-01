// SPDX-License-Identifier: AGPL-3.0-or-later
// A phone in landscape is wider than the site's tablet breakpoint, but
// still needs the same compact tools above its keyboard.
export const appWriterMedia = '(max-width: 759px), (max-width: 1024px) and (max-height: 520px)';

// The workspace id already includes both the account profile and the Git ref.
const key = (workspace: string) => 'rinspace:app:last-file:' + workspace;
const source = (path?: string): path is string => Boolean(path && path.length <= 2048 &&
  /^\/[^\\\0\r\n]+\.(md|tex|typ|bib|sty|cls)$/i.test(path) &&
  path.split('/').slice(1).every(part => part && !part.startsWith('.')));

export function rememberAppFile(workspace: string, path?: string) {
  if (!source(path)) return;
  try { localStorage.setItem(key(workspace), path); } catch { /* Optional preference. */ }
}

export function appLaunch(location: Location, coordinate: string) {
  const url = new URLSearchParams(location.search);
  const [owner, repository] = coordinate.split('/');
  const channel = url.get('appWriter');
  const matches = Object.entries({ mode: 'managed', ref: 'main', owner, repository }).every(([param, value]) =>
    url.getAll(param).length === 1 && url.get(param) === value);
  if (location.origin !== 'https://rinspace.com' || location.pathname !== '/editor/' ||
    !channel || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(channel) ||
    !/^[ab]\/[1-9]\d{0,18}$/.test(coordinate) || url.getAll('appWriter').length !== 1 || !matches) return;
  return { channel, owner, repository };
}

// An invalid remembered path or an edited template falls back to the manifest
// entry already selected by the managed workspace. Never create or repair files here.
export async function appEntryFile(workspace: string, coordinate: string,
  exists: (path: string) => Promise<boolean>, firstPage: () => Promise<string | undefined>) {
  if (!('ReactNativeWebView' in window) || window !== window.top || !appLaunch(window.location, coordinate)) return;
  try {
    const last = localStorage.getItem(key(workspace));
    if (last && source(last)) return await exists(last) ? last : undefined;
    if (coordinate.startsWith('b/') && new URLSearchParams(window.location.search).get('start') === 'body') {
      const path = await firstPage();
      if (source(path) && await exists(path)) return path;
    }
  } catch { /* Fall back to the existing entry. */ }
}
