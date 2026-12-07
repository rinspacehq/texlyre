// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';
import { fileStoreService } from '@/services/FileStoreService';
import { loadRinspaceSession } from '../../workspace/rinspace/RinspaceSession';

export function parseQuiverSource(source: string) {
  const invalid = () => new Error(t('Invalid Quiver diagram source'));
  if (source.length > 128 * 1024) throw invalid();
  const begin = /\\begin\{tikzcd\}\s*/.exec(source);
  if (!begin) throw invalid();
  let cursor = begin.index + begin[0].length;
  let options = '';
  if (source[cursor] === '[') {
    const start = ++cursor;
    let depth = 1;
    for (; cursor < source.length; cursor++) {
      if (source[cursor] === '\\') { cursor++; continue; }
      if (source[cursor] === '[') depth++;
      if (source[cursor] === ']' && --depth === 0) break;
    }
    if (depth !== 0) throw invalid();
    options = source.slice(start, cursor++);
  }
  const end = source.indexOf('\\end{tikzcd}', cursor);
  const body = end < 0 ? '' : source.slice(cursor, end).trim();
  if (!body) throw invalid();
  return { options, body };
}

export async function createQuiverProjectAssets(projectId: string, source: string, signal: AbortSignal) {
  const parsed = parseQuiverSource(source);
  const session = await loadRinspaceSession(globalThis.fetch, signal);
  const response = await fetch('/api/author/diagrams/tikzcd', {
    method: 'POST', credentials: 'include', signal,
    headers: { 'Content-Type': 'application/json', 'X-Rinspace-CSRF': session.csrfToken },
    body: JSON.stringify(parsed),
  });
  const payload = await response.json() as { svg?: string; message?: string; error?: string };
  if (!response.ok || !payload.svg?.trimStart().startsWith('<svg'))
    throw new Error(payload.message || payload.error || t('Unable to render the Quiver diagram'));
  if (signal.aborted || fileStoreService.getCurrentProjectId() !== projectId) throw new Error(t('Workspace changed'));
  const currentSession = await loadRinspaceSession(globalThis.fetch, signal);
  if (currentSession.user.id !== session.user.id) throw new Error(t('The account or draft changed'));
  const id = `qv_${crypto.randomUUID().replaceAll('-', '')}`;
  const svgPath = `assets/quiver/${id}.svg`;
  const sourcePath = `assets/quiver/${id}.tikzcd`;
  for (const [path, content, mimeType] of [[sourcePath, source, 'text/plain'], [svgPath, payload.svg, 'image/svg+xml']]) {
    if (signal.aborted || fileStoreService.getCurrentProjectId() !== projectId) throw new Error(t('Workspace changed'));
    const result = await fileStoreService.createTextFileIfAbsent({ id: `${id}:${path.endsWith('.svg') ? 'preview' : 'source'}`, path: `/${path}`, name: path.split('/').pop()!, type: 'file', content, mimeType, isBinary: false, lastModified: Date.now() });
    if (result.status !== 'created') throw new Error(t('A file already exists at this path'));
  }
  // Keep the .tikzcd source if later insertion fails. Never replace an old diagram.
  return { svgPath, sourcePath };
}

export function quiverRelativePath(file: string, path: string) {
  const directory = file.replace(/^\//, '').split('/').slice(0, -1);
  return '../'.repeat(directory.length) + path;
}
