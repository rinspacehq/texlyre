// SPDX-License-Identifier: AGPL-3.0-or-later
export const t = key => key;
export const gitService = {}, gitSyncService = {}, collabService = {};
export const isTemporaryFile = () => false;
export const isBinaryFile = () => false;
export const validateFileName = () => ({valid: true});
export const getMimeType = () => 'text/plain';
export const createNamedLogger = () => ({error(){}, warn(){}, debug(){}, info(){}});
const file = {
	id: 'intro', type: 'file', path: '/chapters/02.md',
	content: '错误证明\n原有公式', lastModified: 1,
};
export let writes = 0;
export const fileStoreService = {
	getCurrentProjectId: () => 'project',
	getAllFiles: async () => [file],
	getFileByPath: async path => path === file.path ? {...file} : undefined,
	getFile: async id => id === file.id ? {...file} : undefined,
	updateFileContentIfUnchanged: async () => { writes++; throw Error('unexpected write'); },
};

export const fileHandlerService = {
	mirrorFiles: async () => ({entries:[{reason:'not-linked'}]}),
	removeFromDisk: async () => {},
	hasWorkspacePermissionPending: () => false,
	rememberPermissionPendingOriginal: () => {},
};
export const quotaService = {ensureSpace:async()=>{},markStale:()=>{}};
export const isQuotaExceededError = () => false;
export const fileConflictPromptService = {};
export class FileOperationCancelledError extends Error {}
export const mergeResolutionService = {};
export const toArrayBuffer = value => value.buffer;
