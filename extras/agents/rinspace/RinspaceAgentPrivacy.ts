// SPDX-License-Identifier: AGPL-3.0-or-later

// Match credential formats and explicit assignments. Words like "token",
// "key" and "secret" alone occur frequently in manuscripts and examples.
const privateKey = /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----/i;
const credential = /(?:\bBearer\s+[a-z0-9._~+\/=-]{12,}|\b(?:gh[pours]_|github_pat_|sk-(?:proj-)?|AKIA)[a-z0-9_-]{16,}|\b(?:access[_-]?token|refresh[_-]?token|api[_-]?key|password|authorization|cookie|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"'<>;,\\]{8,}|https?:\/\/[^:/\s]+:[^@\s]+@)/i;
export const privateNotice = '检测到凭据。请从资料中移除，认证信息仅在专用设置中填写。';
export function sensitive(text: string) {
	return privateKey.test(text) || credential.test(text);
}
export function sensitiveData(data: unknown, depth = 0): boolean {
	if (typeof data === 'string') return sensitive(data);
	if (typeof data !== 'object' || !data) return false;
	if (depth > 30) return true;
	return Object.entries(data).some(([key, v]) => sensitive(key) ||
		(typeof v === 'string' && sensitive(key + '=' + v)) || sensitiveData(v, depth + 1));
}
export const safeLog = (text: string) => sensitive(text) ? privateNotice : text;
