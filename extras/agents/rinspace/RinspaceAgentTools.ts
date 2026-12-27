// SPDX-License-Identifier: AGPL-3.0-or-later
import { guard, type PolicyJournal } from './RinspaceAgentPolicyModel';
import { privateNotice, sensitive, sensitiveData, safeLog } from './RinspaceAgentPrivacy';
import { mapUndo, patchReceipt, type PatchReceipt } from './RinspaceAgentReview';
import { diagnosis, type BuildHistory } from './RinspaceAgentBuild';
import { changedStatement } from './RinspaceProofScope';
import { addedChapters, chapterNumbers, validateAuthorEdit } from './RinspaceAgentAuthoring';
import { applyBatch, linkedEdits, type LinkedEdit, renameProposal, type RenameMode, type RenameProposal } from './RinspaceAgentRefactor';
import { hasHeading, rankedEvidence, WorkIndex } from './RinspaceAgentIndex';
import { orderedSources, pathIsPrivate, projectOutline, referencePath } from './RinspaceAgentFiles';
import type { AgentOutbox } from './RinspaceAgentOutbox';
import { readPage, toolResultBytes } from './RinspaceReadPage';
import { nanoid } from 'nanoid';
import {
	createTool,
	type AgentAfterToolContext,
	type AgentAfterToolResult,
	type AgentBeforeToolContext,
	type AgentBeforeToolResult,
	type AgentTool,
	type AgentToolContext,
	type ToolPolicy,
} from '@rinspacehq/cline-embed';

import { parseLatexLog } from '../../loggers/latex_visualizer/parser';
import { parseTypstLog } from '../../loggers/typst_visualizer/parser';
import { collabService } from '@/services/CollabService';
import {
	applyDocumentTextEdits,
	HostDocumentEditOrigin,
	type DocumentTextEdit,
} from '@/services/DocumentTextEdits';
import { fileStoreService } from '@/services/FileStoreService';
import { sha256 } from './RinspaceAgentCommitScope';
import { isGitPushPreview } from './RinspaceAgentGitPreview';
import { gitService } from '@/services/GitService';
import type {
	GitPushPreview,
	GitPushSummary,
} from '@/services/GitSyncService';
import { SearchService } from '@/services/SearchService';
import type { Document } from '@/types/documents';
import {
	getMimeType,
	isBinaryFile,
	validateFileName,
} from '@/utils/fileUtils';

const LIMITS = {
	list: 200,
	readFiles: 16,
	fileBytes: 512 * 1024,

	indexFiles: 2000,
	searchMatches: 100,
	diagnostics: 100,
	gitChanges: 100,
	comparisonBytes: 32 * 1024,
	patchEdits: 64,
	compileDiagnostics: 4,
	compileIntervalMs: 1500,
	outputBytes: toolResultBytes,
} as const;

export interface RinspaceAgentDiagnosticSource {
	id: 'latex' | 'typst' | 'markdown' | 'external';
	status: 'idle' | 'running' | 'success' | 'error';
	error: string | null;
	log: string;
}

export interface RinspaceAgentCompileResult {
	preview?: import('./RinspaceAgentPreview').Preview;
	compilerId: string;
	mainFile: string;
	status: 'success' | 'error';
	error: string | null;
	log: string;
	outputBytes?: number;
}

export interface RinspaceAgentToolHost {
	actorId?: string;
	trace?: import('./RinspaceAgentTrace').AgentTrace;
	index?: WorkIndex;
	builds?: BuildHistory;
	coordinate?: string;
	preview?: import('./RinspaceAgentStream').PreviewListener;
	entryPoint?: () => { entry: string; book: boolean } | undefined;
	hasCorrection?: () => boolean;
	protectStatement?: () => boolean;
	singularTitle?: () => string | undefined;
	references?: import('./RinspaceAgentPrompt').ReferencePolicy;
	permissions?: import('./RinspaceAgentPermissionsModel').AgentPermissions;
	journal?: PolicyJournal;
	checkAction?: (name: string, input: unknown) => string | undefined;
	outbox?: AgentOutbox;
	projectId: string;
	runId: string;
	round?: () => string;
	beforeWrite?: (receipt: PatchReceipt) => void;
	restoreLinked?: (documentId: string, path: string, content: string, origin: HostDocumentEditOrigin) => boolean;
	onPatch?: (receipt: PatchReceipt) => void;
	onLocalWrite?: (path: string, before: string | null, after: string | null) => void;
	onWrite?: (path: string, before: string | null, after: string | null) => void;
	isActive: () => boolean;
	getDocuments: () => readonly Document[];
	activeEditor?: () => { fileId?: string; documentId?: string } | undefined;
	getDiagnostics: () => readonly RinspaceAgentDiagnosticSource[];
	readOpenFileContent: (fileId: string) => string | undefined;
	previewOpenFileContent?: (fileId: string, content: string) => string;
	prepareOpenFileEdit: (fileId: string) => Promise<void>;
	applyOpenFileEdits: (
		fileId: string,
		expectedContent: string,
		edits: readonly DocumentTextEdit[],
		origin: HostDocumentEditOrigin,
	) => 'not-open' | 'conflict' | 'updated';
	markOpenFilePersisted: (fileId: string, content: string) => void;
	renameLinkedDocument: (
		documentId: string,
		expectedPath: string,
		path: string,
		origin: unknown,
	) => boolean;
	deleteLinkedDocument: (
		documentId: string,
		expectedPath: string,
		origin: unknown,
	) => boolean;
	compileProject: (signal?: AbortSignal) => Promise<RinspaceAgentCompileResult>;
	createGitCommit: (message: string) => Promise<string>;
	prepareGitPush: () => Promise<GitPushPreview>;
	pushGitCommits: (preview: GitPushPreview) => Promise<GitPushSummary>;
}

export interface RinspaceAgentToolSet {
	tools: readonly AgentTool[];
	policies: Readonly<Record<string, Readonly<ToolPolicy>>>;
	workspace: () => Promise<string>;
	afterTool: (context: AgentAfterToolContext) => AgentAfterToolResult;
	beforeTool: (
		context: AgentBeforeToolContext,
	) => Promise<AgentBeforeToolResult | undefined>;
}

interface ToolError {
	ok: false;
	error: {
		code: 'cancelled' | 'invalid_input' | 'workspace_changed' | 'path_forbidden' | 'not_found' | 'not_text' | 'limit_exceeded' | 'conflict' | 'busy';
		message: string;
		limit?: number;
		actual?: number;
		retry?: Record<string, unknown>;
	};
}

interface TextRecord {
	fileId: string;
	path: string;
	content: string;
	storedContent: string;
	contentSha256: string;
	bytes: number;
	totalLines: number;
	documentId?: string;
}

interface ToolDependencies {
	files: Pick<typeof fileStoreService, 'getCurrentProjectId' | 'getAllFiles' | 'getFile' | 'getFileByPath' | 'updateFileContentIfUnchanged' | 'createTextFileIfAbsent' | 'moveTextFileIfUnchanged' | 'deleteTextFileIfUnchanged' | 'restoreTextFileIfDeleted'>;
	collab: Pick<typeof collabService, 'readDocumentContent' | 'updateDocumentContent'>;
	git: Pick<typeof gitService, 'isInitialized' | 'getCurrentBranch' | 'getHeadOid' | 'getWorktreeBaseOid' | 'getChanges' | 'getWorktreeChanges' | 'compareFile'>;
}

const dependencies: ToolDependencies = {
	files: fileStoreService,
	collab: collabService,
	git: gitService,
};

function failure(
	code: ToolError['error']['code'],
	message: string,
	extra: Omit<ToolError['error'], 'code' | 'message'> = {},
): ToolError {
	return { ok: false, error: { code, message, ...extra } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedInteger(
	value: unknown,
	fallback: number,
	minimum: number,
	maximum: number,
): number | null {
	if (value === undefined) return fallback;
	return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum
		? Number(value)
		: null;
}

const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;

const isControlCharacter = (character: string): boolean => {
	const code = character.charCodeAt(0);
	return code <= 31 || code === 127;
};

export function normalizeAgentProjectPath(value: unknown): string | ToolError {
	if (typeof value !== 'string' || !value || byteLength(value) > 1024) {
		return failure('invalid_input', 'A project-relative path of at most 1024 bytes is required');
	}
	if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/.test(value) || Array.from(value).some(isControlCharacter)) {
		return failure('path_forbidden', 'Absolute, platform and control-character paths are forbidden');
	}
	const parts = value.split('/');
	if (parts.some((part) => !part || part === '.' || part === '..')) {
		return failure('path_forbidden', 'Path traversal and empty segments are forbidden');
	}
	return parts.join('/');
}

const relativePath = (path: string) => path.replace(/^\/+/, '');

function writablePathError(path: string): ToolError | null {
	const invalid = path
		.split('/')
		.find((part) => part !== part.trim() || !validateFileName(part).valid);
	return invalid
		? failure(
			'path_forbidden',
			`Agent write target contains an invalid file name segment: ${invalid}`,
		)
		: null;
}

function activeError(host: RinspaceAgentToolHost, context?: AgentToolContext): ToolError | null {
	if (context?.signal?.aborted || (context && host.hasCorrection?.())) {
		return failure('cancelled', 'The previous action was cancelled. Follow the latest user instruction.');
	}
	if (
		!host.isActive() ||
		dependencies.files.getCurrentProjectId() !== host.projectId ||
		(context?.sessionId !== undefined && context.sessionId !== host.runId) ||
		(context?.conversationId !== undefined && context.conversationId !== host.runId)
	) {
		return failure('workspace_changed', 'The task no longer owns the active managed project; start a new task');
	}
	return null;
}

function decodeText(content: string | ArrayBuffer): string | ToolError {
	if (typeof content === 'string') return content;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(content);
	} catch {
		return failure('not_text', 'File bytes are not valid UTF-8 text');
	}
}

async function readText(path: string, host: RinspaceAgentToolHost): Promise<TextRecord | ToolError> {
	const inactive = activeError(host);
	if (inactive) return inactive;
	if (pathIsPrivate(path)) return failure('path_forbidden', `Private metadata or cache path is forbidden: ${path}`);
	const metadata = await dependencies.files.getFileByPath(`/${path}`, false);
	const changedAfterMetadata = activeError(host);
	if (changedAfterMetadata) return changedAfterMetadata;
	if (!metadata || metadata.type !== 'file') return failure('not_found', `Project file does not exist: ${path}`);
	if (metadata.isBinary || isBinaryFile(metadata.path)) return failure('not_text', `Binary file is not readable: ${path}`);
	const stored = await dependencies.files.getFile(metadata.id);
	const changedAfterContent = activeError(host);
	if (changedAfterContent) return changedAfterContent;
	if (!stored || stored.content === undefined) return failure('not_found', `File content is unavailable: ${path}`);
	const storedContent = decodeText(stored.content);
	if (typeof storedContent !== 'string') return storedContent;
	const live = metadata.documentId
		? await dependencies.collab.readDocumentContent(host.projectId, metadata.documentId)
		: host.readOpenFileContent(metadata.id);
	const changedAfterLiveRead = activeError(host);
	if (changedAfterLiveRead) return changedAfterLiveRead;
	const decoded = live ?? storedContent;
	if (sensitive(decoded) || sensitive(storedContent)) return failure('path_forbidden', privateNotice);
	const bytes = byteLength(decoded);
	if (bytes > LIMITS.fileBytes) {
		return failure('limit_exceeded', `File exceeds the Agent text limit: ${path}`, {
			limit: LIMITS.fileBytes,
			actual: bytes,
			retry: { action: 'exclude_file', path },
		});
	}
	return {
		fileId: metadata.id,
		path,
		content: decoded,
		storedContent,
		contentSha256: await sha256(decoded),
		bytes,
		totalLines: decoded.split('\n').length,
		documentId: metadata.documentId,
	};
}

async function synchronizeStoredText(
	record: TextRecord,
	host: RinspaceAgentToolHost,
): Promise<string | ToolError> {
	if (record.storedContent === record.content) return record.content;
	const synchronized = await dependencies.files.updateFileContentIfUnchanged(
		record.fileId,
		record.storedContent,
		record.content,
	);
	const changed = activeError(host);
	if (changed) return changed;
	if (synchronized.status === 'updated') return record.content;

	const latest = await dependencies.files.getFile(record.fileId);
	const changedAfterRead = activeError(host);
	if (changedAfterRead) return changedAfterRead;
	const latestContent = latest?.content === undefined
		? null
		: decodeText(latest.content);
	if (latestContent === record.content) return record.content;
	return failure(
		'conflict',
		`Stored content changed before the file structure update: ${record.path}`,
		{ retry: { action: 'read_project_files', path: record.path } },
	);
}

function bound<T extends object>(value: T, retry: Record<string, unknown>): T | ToolError {
	const actual = byteLength(JSON.stringify(value));
	return actual <= LIMITS.outputBytes
		? value
		: failure('limit_exceeded', 'Tool output exceeds the response limit', {
			limit: LIMITS.outputBytes,
			actual,
			retry,
		});
}

// Number from the complete, current catalog, never from a filtered or
// paginated listing. Only enrich paths already visible in this response.
async function catalogPositions(host: RinspaceAgentToolHost) {
	const positions = new Map<string, string>();
	const source = host.entryPoint?.();
	if (!source?.book || !source.entry.endsWith('.md') || host.references?.outline === false ||
		host.references?.exclusions.has(source.entry) || normalizeAgentProjectPath(source.entry) !== source.entry) {
		return positions;
	}
	const root = await readText(source.entry, host);
	if ('content' in root && (host.references?.outline ?? true) && !host.references?.exclusions.has(source.entry)) {
		for (const [path, number] of chapterNumbers(root.content)) {
			if (!host.references?.exclusions.has(path)) positions.set(path, number);
		}
	}
	return positions;
}

function listTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'list_project_files',
		description: 'List active project metadata. For Markdown books, catalogPosition gives chapter and subsection numbers in reading order. Read the relevant chapter directly.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				path: { type: 'string', maxLength: 1024 },
				offset: { type: 'integer', minimum: 0 },
				limit: { type: 'integer', minimum: 1, maximum: LIMITS.list },
			},
		},
		executionMode: 'parallel',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input)) return failure('invalid_input', 'Input must be an object');
			const offset = boundedInteger(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
			const limit = boundedInteger(input.limit, 100, 1, LIMITS.list);
			if (offset === null || limit === null) return failure('invalid_input', 'Invalid offset or limit');
			let prefix = '';
			if (input.path !== undefined && input.path !== '') {
				const normalized = normalizeAgentProjectPath(input.path);
				if (typeof normalized !== 'string') return normalized;
				if (pathIsPrivate(normalized)) return failure('path_forbidden', `Private path is forbidden: ${normalized}`);
				prefix = normalized;
			}
			const visible = (await dependencies.files.getAllFiles(false, false, false))
				.map((node) => ({ node, path: relativePath(node.path) }))
				.filter(({ path }) => path && !pathIsPrivate(path))
				.filter(({ path }) => !prefix || path === prefix || path.startsWith(`${prefix}/`))
				.sort((left, right) => left.path.localeCompare(right.path));
			const page = visible.slice(offset, offset + limit);
			const positions = page.some(item => item.path.endsWith('.md')) ? await catalogPositions(host) : undefined;
			const changed = activeError(host, context);
			if (changed) return changed;
			const entries = page.map(({ node, path }) => ({
				...(positions?.has(path) ? { catalogPosition: positions.get(path) } : {}),
				fileId: node.id,
				path,
				type: node.type,
				size: node.size ?? null,
				lastModified: node.lastModified,
			}));
			return bound({
				ok: true,
				projectId: host.projectId,
				entries,
				total: visible.length,
				nextOffset: offset + entries.length < visible.length ? offset + entries.length : null,
			}, { path: prefix || undefined, offset, limit: Math.max(1, Math.floor(limit / 2)) });
		},
	});
}

function readTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'read_project_files',
		description: 'Read bounded UTF-8 files from the current FileStore/Y.Text view with SHA-256 baselines. Use relative paths. For partial results pass next as the next file request. The first line begins at startColumn (1-based UTF-16); use numberedContent.',
		inputSchema: {
			type: 'object', additionalProperties: false, required: ['files'],
			properties: {
				files: {
					type: 'array', minItems: 1, maxItems: LIMITS.readFiles,
					items: {
						type: 'object', additionalProperties: false, required: ['path'],
						properties: {
							path: { type: 'string', maxLength: 1024 },
							startLine: { type: 'integer', minimum: 1 },
							startColumn: { type: 'integer', minimum: 1 },
							endLine: { type: 'integer', minimum: 1 },
						},
					},
				},
			},
		},
		executionMode: 'parallel',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || !Array.isArray(input.files) || input.files.length < 1 || input.files.length > LIMITS.readFiles) {
				return failure('invalid_input', `files must contain 1-${LIMITS.readFiles} requests`);
			}
			const requests = input.files;
			const files = [];
			let positions: Map<string, string> | undefined;
			let remaining = toolResultBytes - 512;
			for (const request of requests) {
				if (!isRecord(request)) return failure('invalid_input', 'Every file request must be an object');
				// TeXlyre labels files with a leading slash. Only reads accept this
				// display form. Keep the shared path and write validators strict.
				const inputPath = request.path;
				const path = normalizeAgentProjectPath(
					typeof inputPath === 'string' && inputPath.startsWith('/') ? inputPath.slice(1) : inputPath,
				);
				if (typeof path !== 'string') return path;
				const startLine = boundedInteger(request.startLine, 1, 1, Number.MAX_SAFE_INTEGER);
				const requestedEnd = request.endLine === undefined
					? undefined
					: boundedInteger(request.endLine, 1, 1, Number.MAX_SAFE_INTEGER);
				if (startLine === null || requestedEnd === null || (requestedEnd !== undefined && requestedEnd < startLine)) {
					return failure('invalid_input', `Invalid line range for ${path}`);
				}
				const record = await readText(path, host);
				if (!('content' in record)) return record;
				const column = boundedInteger(request.startColumn, 1, 1, Number.MAX_SAFE_INTEGER);
				if (column === null) return failure('invalid_input', 'Invalid startColumn');
				const budget = Math.floor(remaining / (requests.length - files.length));
				const page = readPage(record, startLine, column, requestedEnd, budget);
				if (!page) return failure('invalid_input', 'Check the range or request one file at a time', { retry: { files: [{ path }] } });
				if (path.endsWith('.md') && path !== host.entryPoint?.()?.entry) {
					positions ??= await catalogPositions(host);
					const interrupted = activeError(host, context);
					if (interrupted) return interrupted;
					const chapter = positions.get(path);
					if (chapter) {
						const numbered = { ...page, catalogPosition: chapter };
						const size = byteLength(JSON.stringify(numbered));
						if (size < budget) {
							files.push(numbered);
							remaining -= size + 1;
							continue;
						}
					}
				}
				files.push(page);
				remaining -= byteLength(JSON.stringify(page)) + 1;
			}
			return bound({ ok: true, projectId: host.projectId, files }, { files: requests.slice(0, 1) });
		},
	});
}

function textPositionOffset(
	content: string,
	lineValue: unknown,
	columnValue: unknown,
	throughLineEnd = false,
): number | null {
	if (
		!Number.isSafeInteger(lineValue) ||
		!Number.isSafeInteger(columnValue) ||
		Number(lineValue) < 1 ||
		Number(columnValue) < 1
	) {
		return null;
	}
	const line = Number(lineValue);
	const column = Number(columnValue);
	let currentLine = 1;
	let start = 0;
	while (currentLine < line) {
		const newline = content.indexOf('\n', start);
		if (newline < 0) return null;
		start = newline + 1;
		currentLine += 1;
	}
	const newline = content.indexOf('\n', start);
	const rawEnd = newline < 0 ? content.length : newline;
	const end = rawEnd > start && content[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
	if (throughLineEnd) return end;
	if (column - 1 > end - start) return null;
	const offset = start + column - 1;
	if (offset > start && /[\uD800-\uDBFF]/.test(content[offset - 1]) && /[\uDC00-\uDFFF]/.test(content[offset])) return null;
	return offset;
}

export async function undoAgentPatch(host: RinspaceAgentToolHost, receipt: PatchReceipt, index?: number) {
	if (activeError(host) || receipt.pending || normalizeAgentProjectPath(receipt.path) !== receipt.path ||
		pathIsPrivate(receipt.path) || isBinaryFile(receipt.path)) throw new Error('无法核对这次写入。');
	const isolated = { ...host, beforeWrite: undefined, onPatch: undefined };
	if (receipt.kind === 'delete') {
		const expected = receipt.parts[0].insert;
		const file = await dependencies.files.getFile(receipt.fileId);
		if (!file?.isDeleted || file.path !== '/' + receipt.path || file.documentId !== receipt.documentId ||
			(await dependencies.files.getFileByPath(file.path, false)) || activeError(host)) throw new Error('原路径已被使用。');
		if (receipt.documentId) {
			const live = await dependencies.collab.readDocumentContent(host.projectId, receipt.documentId);
			if (!host.restoreLinked || activeError(host) || (live !== undefined && live !== expected))
				throw new Error('协作文档已有更新。');
		}
		const restored = await dependencies.files.restoreTextFileIfDeleted(receipt.fileId, file.path, expected);
		if (restored.status !== 'updated' || activeError(host)) throw new Error('原文件已变化，无法恢复。');
		if (receipt.documentId && !host.restoreLinked!(receipt.documentId, receipt.path, expected,
			new HostDocumentEditOrigin('rinspace-agent', 'undo-' + nanoid()))) {
			await dependencies.files.deleteTextFileIfUnchanged(receipt.fileId, file.path, expected);
			throw new Error('协作文档已有更新。');
		}
		host.onWrite?.(receipt.path, null, await sha256(expected));
		return;
	}
	const record = await readText(receipt.path, host);
	if (!('content' in record) || record.fileId !== receipt.fileId) throw new Error('原文件已切换，无法撤销。');
	if (receipt.kind === 'create' || receipt.kind === 'rename') {
		if (record.content !== receipt.after) throw new Error('文件已有其他修改，无法安全恢复。');
		const tool = receipt.kind === 'create' ? deleteFileTool(isolated, receipt.fileId) : renameFileTool(isolated, receipt.fileId);
		const result = await tool.execute({
			path: receipt.path, expectedSha256: record.contentSha256,
			...(receipt.previousPath ? { newPath: receipt.previousPath } : {}),
		}, { agentId: 'review', iteration: 0, toolCallId: 'undo-' + nanoid() });
		if (!isRecord(result) || !result.ok) throw new Error('文件或路径已变化，无法安全恢复。');
		return;
	}
	const ranges = mapUndo(receipt, record.content, index === undefined ? receipt.parts : [receipt.parts[index]]);
	const position = (offset: number) => ({
		line: record.content.slice(0, offset).split('\n').length,
		column: offset === 0 ? 1 : offset - record.content.lastIndexOf('\n', offset - 1),
	});
	const result = await patchTool(isolated, record.fileId).execute({
		path: record.path, expectedSha256: record.contentSha256,
		edits: ranges.map(({ from, to, insert }) => {
			const start = position(from), end = position(to);
			return { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column, replacement: insert };
		}),
	}, { agentId: 'review', iteration: 0, toolCallId: 'undo-' + nanoid() });
	if (!isRecord(result) || !result.ok) throw new Error('文件已经变化，未能撤销。请重新核对。');
}

async function authorCheck(host: RinspaceAgentToolHost, path: string, before: string, after: string) {
	if (!host.coordinate) return;
	const [owner, repository] = host.coordinate.split('/');
	const entry = host.entryPoint?.()?.entry ?? '';
	if (path !== 'rinspace.yaml' && (!path.endsWith('.md') || !entry.endsWith('.md'))) return;
	const files = new Set((await dependencies.files.getAllFiles(false, false, false))
		.filter(file => !file.isDeleted && file.type === 'file').map(file => file.path));
	const root = owner === 'b' && path !== 'rinspace.yaml' && path !== entry ? await readText(entry, host) : undefined;
	if (root && !('content' in root)) return root;
	try {
		validateAuthorEdit({ owner, repository, entry, files, catalog: root?.content }, path, before, after);
		if (owner === 'b' && path === entry && entry.endsWith('.md')) {
			const chapters = addedChapters(before, after);
			if (chapters.length > LIMITS.readFiles) return failure('invalid_input', '请分批加入章节，每次至多 ' + LIMITS.readFiles + ' 章。');
			for (const chapter of chapters) {
				const record = await readText(chapter, host);
				if (!('content' in record)) return record;
				validateAuthorEdit({ owner, repository, entry, files, catalog: after }, chapter, '', record.content);
			}
		}
	} catch (error) {
		return failure('invalid_input', error instanceof Error ? error.message.slice(0, 500) : '请检查作品清单与正文结构。');
	}
}

function patchTool(host: RinspaceAgentToolHost, targetId?: string): AgentTool {
	return createTool({
		name: 'apply_project_patch',
		description: 'Apply bounded text edits using the latest SHA-256 baseline and numberedContent from read_project_files. Use wholeLines:true for complete lines or oldText for one exact match in the line range, omitting columns. Otherwise both UTF-16 columns are required and 1-based; the end position is exclusive. Equal start/end positions insert text without replacing it. Read again after conflicts or invalid ranges; never guess coordinates.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['path', 'expectedSha256', 'edits'],
			properties: {
				path: { type: 'string', minLength: 1, maxLength: 1024 },
				expectedSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
				edits: {
					type: 'array',
					minItems: 1,
					maxItems: LIMITS.patchEdits,
					items: {
						type: 'object',
						additionalProperties: false,
						required: ['startLine', 'endLine', 'replacement'],
						properties: {
							oldText: { type: 'string', minLength: 1, maxLength: 4096, description: 'Exact original substring occurring once in startLine through endLine. Do not specify columns or wholeLines.' },
							wholeLines: { type: 'boolean', description: 'Replace complete lines startLine through endLine inclusive. Omit both columns. The final line break is preserved.' },
							startLine: { type: 'integer', minimum: 1, description: '1-based line from numberedContent.' },
							startColumn: { type: 'integer', minimum: 1, description: '1-based UTF-16 column in the original line, excluding its number prefix.' },
							endLine: { type: 'integer', minimum: 1, description: '1-based line containing the exclusive end position.' },
							endColumn: { type: 'integer', minimum: 1, description: 'Exclusive 1-based UTF-16 column; line text length + 1 denotes end of line.' },
							replacement: { type: 'string', maxLength: LIMITS.fileBytes },
						},
					},
				},
			},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (
				!isRecord(input) ||
				typeof input.expectedSha256 !== 'string' ||
				!/^[0-9a-f]{64}$/.test(input.expectedSha256) ||
				!Array.isArray(input.edits) ||
				input.edits.length < 1 ||
				input.edits.length > LIMITS.patchEdits
			) {
				return failure('invalid_input', 'A path, lowercase SHA-256 baseline and bounded edits are required');
			}
			const path = normalizeAgentProjectPath(input.path);
			if (typeof path !== 'string') return path;
			let record = await readText(path, host);
			if (!('content' in record)) return record;
			if (!record.documentId) {
				await host.prepareOpenFileEdit(record.fileId);
				const refreshed = await readText(path, host);
				if (!('content' in refreshed)) return refreshed;
				record = refreshed;
			}
			if ((targetId && targetId !== record.fileId) || record.contentSha256 !== input.expectedSha256) {
				return failure('conflict', 'File content changed after the Agent read it; read the file again before editing', {
					retry: { action: 'read_project_files', path, actualSha256: record.contentSha256 },
				});
			}
			const edits: DocumentTextEdit[] = [];
			for (const candidate of input.edits) {
				if (!isRecord(candidate) || typeof candidate.replacement !== 'string') {
					return failure('invalid_input', 'Every text edit requires positions and replacement text');
				}
				const whole = candidate.wholeLines === true;
				const literal = candidate.oldText;
				const match = literal !== undefined;
				const byLine = whole || match;
				if (match && (typeof literal !== 'string' || literal.length === 0 || literal.length > 4096 || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(literal) || whole)) {
					return failure('invalid_input', 'Use one exact oldText (up to 4096 UTF-16 units) or wholeLines:true.');
				}
				if ((candidate.wholeLines !== undefined && typeof candidate.wholeLines !== 'boolean') ||
					(byLine && (candidate.startColumn !== undefined || candidate.endColumn !== undefined))) {
					return failure('invalid_input', 'Omit columns with oldText or wholeLines. Otherwise provide both columns.');
				}
				let from = textPositionOffset(record.content, candidate.startLine, byLine ? 1 : candidate.startColumn);
				let to = textPositionOffset(record.content, candidate.endLine, byLine ? 1 : candidate.endColumn, byLine);
				if (from === null || to === null || to < from) {
					const lines = record.content.split('\n');
					const requestedLines = [...new Set([candidate.startLine, candidate.endLine])]
						.filter((line): line is number => Number.isSafeInteger(line) && Number(line) >= 1 && Number(line) <= lines.length);
					const firstLine = requestedLines[0] ?? 1;
					return failure('invalid_input', `Invalid text range for ${path}. Read the suggested numbered lines before editing; do not guess line or column numbers.`, {
						retry: {
							action: 'read_project_files',
							files: [{ path, startLine: Math.max(1, firstLine - 1), endLine: Math.min(lines.length, firstLine + 1) }],
							totalLines: lines.length,
							coordinateSystem: '1-based lines and UTF-16 columns; end position is exclusive',
							lineBounds: requestedLines.map((line) => ({ line, maxColumn: lines[line - 1].replace(/\r$/, '').length + 1 })),
						},
					});
				}
				if (typeof literal === 'string') {
					const range = record.content.slice(from, to);
					const index = range.indexOf(literal);
					if (index < 0 || index !== range.lastIndexOf(literal))
						return failure('conflict', 'oldText must match exactly once. Read the source and narrow the range or add surrounding text.',
							{ retry:{action:'read_project_files',path} });
					from += index;
					to = from + literal.length;
				}
				const insert = byLine && record.content.includes('\r\n') && !/(^|[^\r])\n/.test(record.content)
					? candidate.replacement.replace(/\r?\n/g, '\r\n') : candidate.replacement;
				edits.push({ from, to, insert });
			}
			let nextContent: string;
			try {
				nextContent = applyDocumentTextEdits(record.content, edits);
			} catch (reason) {
				return failure('invalid_input', reason instanceof Error ? reason.message : 'Invalid text edits');
			}
			if (sensitive(nextContent)) return failure('path_forbidden', privateNotice);
			let nextBytes = byteLength(nextContent);
			if (nextBytes > LIMITS.fileBytes) {
				return failure('limit_exceeded', 'Patched file exceeds the Agent text limit', {
					limit: LIMITS.fileBytes,
					actual: nextBytes,
					retry: { action: 'apply_smaller_patch', path },
				});
			}
			if (!record.documentId && host.previewOpenFileContent) {
				let serialized: string;
				try {
					serialized = host.previewOpenFileContent(record.fileId, nextContent);
				} catch {
					return failure('invalid_input', 'The open editor cannot parse this patch. No edits applied.');
				}
				if (serialized !== nextContent) {
					// A visual editor may supply a final LF when writing at EOF.
					// Include it in the same edit so undo, review, storage and
					// the verified digest all describe the same bytes.
					const end = edits.findIndex(edit => edit.to === record.content.length);
					if (end < 0 || nextContent.endsWith('\n') || serialized !== nextContent + '\n') {
						return failure('invalid_input', 'The visual editor would rewrite the patch. No edits applied. Use a smaller edit preserving the existing Markdown formatting.');
					}
					if (nextBytes + 1 > LIMITS.fileBytes) {
						return failure('limit_exceeded', 'Serialized patch exceeds the Agent text limit');
					}
					edits[end] = { ...edits[end], insert: edits[end].insert + '\n' };
					nextContent = serialized;
					nextBytes++;
				}
			}
			if (!targetId && host.protectStatement?.()) {
				const boundary = changedStatement(record.content, nextContent);
				if (boundary) return failure('invalid_input',
					'The requested proof edit also changes the statement at line ' + boundary.statement +
					'. No edits applied. Keep the statement verbatim and edit the proof starting at line ' + boundary.proof + '.',
					{ retry: { action: 'read_project_files', files: [{ path, startLine: boundary.statement }] } });
			}
			const invalid = await authorCheck(host, path, record.content, nextContent);
			if (invalid) { host.journal?.add('write','author'); return invalid; }
			if (!targetId && host.checkAction) {
				const denial = guard(host.journal,'write',input,()=>host.checkAction!('apply_project_patch',input));
				if (denial) return failure('path_forbidden',denial);
			}
			const changed = activeError(host, context);
			if (changed) return changed;
			const origin = new HostDocumentEditOrigin(
				'rinspace-agent',
				`${host.runId}:${context.toolCallId}`,
			);
			const review = { ...patchReceipt(origin.operationId, record.fileId, path, record.content, nextContent, edits), round: host.round?.() };
			if (record.content !== nextContent) host.beforeWrite?.(review);
			if (record.documentId) {
				let baselineChanged = false;
				try {
					await dependencies.collab.updateDocumentContent(
						host.projectId,
						record.documentId,
						(currentContent) => {
							if (currentContent !== record.content) {
								baselineChanged = true;
								throw new Error('Agent edit baseline changed');
							}
							return nextContent;
						},
						{ edits, origin },
					);
				} catch (reason) {
					if (!baselineChanged) throw reason;
					return failure('conflict', 'Collaborative content changed before the patch transaction; read it again', {
						retry: { action: 'read_project_files', path },
					});
				}
				const current = await readText(path, host);
				if (!('content' in current)) return current;
				if (current.fileId !== record.fileId || current.content !== nextContent) {
					return failure('conflict', 'Collaborative content changed after the Agent transaction; read it again', {
						retry: { action: 'read_project_files', path, actualSha256: current.contentSha256 },
					});
				}
				const persisted = await dependencies.files.updateFileContentIfUnchanged(
					record.fileId,
					record.storedContent,
					nextContent,
				);
				if (persisted.status !== 'updated') {
					const latest = await dependencies.files.getFile(record.fileId);
					const latestContent = latest?.content === undefined
						? null
						: decodeText(latest.content);
					if (latestContent !== nextContent) {
						return failure('conflict', 'Browser persistence changed after the Agent transaction; read it again', {
							retry: { action: 'read_project_files', path },
						});
					}
				}
			} else {
				const openFileUpdate = host.applyOpenFileEdits(
					record.fileId,
					record.content,
					edits,
					origin,
				);
				if (openFileUpdate === 'conflict') {
					return failure('conflict', 'Open editor content changed before the patch transaction; read it again', {
						retry: { action: 'read_project_files', path },
					});
				}
				const update = await dependencies.files.updateFileContentIfUnchanged(
					record.fileId,
					record.storedContent,
					nextContent,
				);
				if (update.status !== 'updated') {
					const latest = await dependencies.files.getFile(record.fileId);
					const latestContent = latest?.content === undefined
						? null
						: decodeText(latest.content);
					if (openFileUpdate === 'updated' && latestContent === nextContent) {
						host.markOpenFilePersisted(record.fileId, nextContent);
					} else {
						return failure('conflict', 'Stored file content changed before the patch write; read it again', {
							retry: { action: 'read_project_files', path },
						});
					}
				} else if (openFileUpdate === 'updated') {
					host.markOpenFilePersisted(record.fileId, nextContent);
				}
				// A successful storage transaction does not guarantee the live
				// editor still contains this revision. Do not retry the patch.
				const current = await readText(path, host);
				if (!('content' in current)) return current;
				if (current.fileId !== record.fileId || current.content !== nextContent || current.storedContent !== nextContent) {
					return failure('conflict', 'The patch was written but the file changed during verification. Re-read before editing.', {
						retry: { action: 'read_project_files', path, actualSha256: current.contentSha256 },
					});
				}
			}
			const afterSha256 = await sha256(nextContent);
			if (record.content !== nextContent) {
				host.onWrite?.(path, record.contentSha256, afterSha256);
				host.onPatch?.(review);
			}
			const first = Math.min(...edits.map(edit=>edit.from));
			const start = first ? nextContent.lastIndexOf('\n', first - 1) + 1 : 0;
			const stop = nextContent.indexOf('\n',first);
			const actual = nextContent.slice(start, stop < 0 ? undefined : stop).replace(/\r$/, '');
			const verified = byteLength(actual) <= 768 ? {line:nextContent.slice(0,first).split('\n').length,text:actual} : undefined;
			return bound({
				ok: true,
				projectId: host.projectId,
				fileId: record.fileId,
				path,
				verified,
				beforeSha256: record.contentSha256,
				afterSha256,
				bytes: nextBytes,
				transactionOrigin: origin.operationId,
			}, { action: 'read_project_files', path });
		},
	});
}

function createFileTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'create_project_file',
		description: 'Create one bounded UTF-8 text file in the active project without overwriting an existing path.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['path', 'content'],
			properties: {
				path: { type: 'string', minLength: 1, maxLength: 1024 },
				content: { type: 'string', maxLength: LIMITS.fileBytes },
			},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || typeof input.content !== 'string') {
				return failure('invalid_input', 'A project-relative path and UTF-8 content are required');
			}
			const path = normalizeAgentProjectPath(input.path);
			if (typeof path !== 'string') return path;
			const invalidPath = writablePathError(path);
			if (invalidPath) return invalidPath;
			if (pathIsPrivate(path) || isBinaryFile(path)) {
				return failure('path_forbidden', `Private, generated or binary file path is forbidden: ${path}`);
			}
			const bytes = byteLength(input.content);
			if (bytes > LIMITS.fileBytes) {
				return failure('limit_exceeded', 'New file exceeds the Agent text limit', {
					limit: LIMITS.fileBytes,
					actual: bytes,
					retry: { action: 'create_smaller_file', path },
				});
			}
			const existing = await dependencies.files.getFileByPath(`/${path}`, true);
			const changed = activeError(host, context);
			if (changed) return changed;
			if (existing && !existing.isDeleted) {
				return failure('conflict', `A project entry already exists at ${path}`, {
					retry: { action: 'choose_another_path', path },
				});
			}
			const invalid = await authorCheck(host, path, '', input.content);
			if (invalid) return invalid;
			const interrupted = activeError(host, context);
			if (interrupted) return interrupted;
			const fileId = existing?.id ?? nanoid();
			const review: PatchReceipt = {
				kind: 'create', round: host.round?.(), id: host.runId + ':' + context.toolCallId,
				fileId, path, after: input.content, parts: [{ from: 0, to: input.content.length, insert: '' }],
			};
			host.beforeWrite?.(review);
			const created = await dependencies.files.createTextFileIfAbsent({
				id: fileId,
				name: path.split('/').at(-1) ?? path,
				path: `/${path}`,
				type: 'file',
				content: input.content,
				isBinary: false,
				mimeType: getMimeType(path),
				lastModified: Date.now(),
			});
			if (created.status !== 'created') {
				return failure('conflict', `A project entry was created at ${path} before the Agent write`, {
					retry: { action: 'choose_another_path', path },
				});
			}
			const contentSha256 = await sha256(input.content);
			host.onWrite?.(path, null, contentSha256);
			host.onPatch?.({ ...review, fileId: created.file.id });
			return {
				ok: true,
				projectId: host.projectId,
				fileId: created.file.id,
				path,
				contentSha256,
				bytes,
			};
		},
	});
}

function renameFileTool(host: RinspaceAgentToolHost, targetId?: string): AgentTool {
	return createTool({
		name: 'rename_project_file',
		description: 'Rename one baseline-bound current-project text file without replacing an existing path.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['path', 'newPath', 'expectedSha256'],
			properties: {
				path: { type: 'string', minLength: 1, maxLength: 1024 },
				newPath: { type: 'string', minLength: 1, maxLength: 1024 },
				expectedSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
			},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || typeof input.expectedSha256 !== 'string') {
				return failure('invalid_input', 'Old path, new path and SHA-256 baseline are required');
			}
			const path = normalizeAgentProjectPath(input.path);
			if (typeof path !== 'string') return path;
			const newPath = normalizeAgentProjectPath(input.newPath);
			if (typeof newPath !== 'string') return newPath;
			if (host.coordinate && [path,newPath].some(name=>name==='rinspace.yaml'||name===host.entryPoint?.()?.entry))
				return failure('path_forbidden', '不能通过改名替换作品清单或编译入口。');
			const invalidNewPath = writablePathError(newPath);
			if (invalidNewPath) return invalidNewPath;
			if (path === newPath || pathIsPrivate(newPath) || isBinaryFile(newPath)) {
				return failure('path_forbidden', 'Rename target must be a distinct visible text-file path');
			}
			const record = await readText(path, host);
			if (!('content' in record)) return record;
			if (record.contentSha256 !== input.expectedSha256) {
				return failure('conflict', 'File content changed before rename; read it again', {
					retry: { action: 'read_project_files', path, actualSha256: record.contentSha256 },
				});
			}
			const existing = await dependencies.files.getFileByPath(`/${newPath}`, false);
			const changed = activeError(host, context);
			if (changed) return changed;
			if (existing) {
				return failure('conflict', `Rename target already exists: ${newPath}`, {
					retry: { action: 'choose_another_path', path: newPath },
				});
			}
			const confirmation = await readText(path, host);
			if (!('content' in confirmation)) return confirmation;
			if (confirmation.fileId !== record.fileId || (targetId && targetId !== record.fileId) || confirmation.contentSha256 !== record.contentSha256) {
				return failure('conflict', 'File content changed while preparing rename; read it again', {
					retry: {
						action: 'read_project_files',
						path,
						actualSha256: confirmation.contentSha256,
					},
				});
			}
			const expectedStoredContent = await synchronizeStoredText(confirmation, host);
			if (typeof expectedStoredContent !== 'string') return expectedStoredContent;
			const interrupted = activeError(host, context);
			if (interrupted) return interrupted;
			const review: PatchReceipt = {
				kind: 'rename', round: host.round?.(), id: host.runId + ':' + context.toolCallId, fileId: confirmation.fileId,
				previousPath: path, path: newPath, after: confirmation.content, parts: [{ from: 0, to: 0, insert: '' }],
			};
			host.beforeWrite?.(review);
			const moved = await dependencies.files.moveTextFileIfUnchanged(
				confirmation.fileId,
				`/${path}`,
				expectedStoredContent,
				`/${newPath}`,
			);
			if (moved.status !== 'updated') {
				return failure('conflict', 'File content, source path or target changed before rename; read the tree again', {
					retry: { action: 'read_project_files', path },
				});
			}
			const origin = new HostDocumentEditOrigin(
				'rinspace-agent',
				`${host.runId}:${context.toolCallId}`,
			);
			if (
				confirmation.documentId &&
				!host.renameLinkedDocument(confirmation.documentId, path, newPath, origin)
			) {
				const rollback = await dependencies.files.moveTextFileIfUnchanged(
					confirmation.fileId,
					`/${newPath}`,
					expectedStoredContent,
					`/${path}`,
				);
				return failure(
					'workspace_changed',
					rollback.status === 'updated'
						? 'Linked document changed during rename; the browser file rename was rolled back'
						: 'Linked document changed and the browser rename could not be rolled back; refresh the project before continuing',
				);
			}
			host.onWrite?.(path, confirmation.contentSha256, null);
			host.onWrite?.(newPath, null, confirmation.contentSha256);
			host.onPatch?.(review);
			return {
				ok: true,
				projectId: host.projectId,
				fileId: moved.file.id,
				oldPath: path,
				path: newPath,
				contentSha256: confirmation.contentSha256,
				transactionOrigin: origin.operationId,
			};
		},
	});
}

function deleteFileTool(host: RinspaceAgentToolHost, targetId?: string): AgentTool {
	return createTool({
		name: 'delete_project_file',
		description: 'Delete one baseline-bound current-project text file while retaining recoverable browser deletion evidence.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['path', 'expectedSha256'],
			properties: {
				path: { type: 'string', minLength: 1, maxLength: 1024 },
				expectedSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
			},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || typeof input.expectedSha256 !== 'string') {
				return failure('invalid_input', 'A path and SHA-256 baseline are required');
			}
			const path = normalizeAgentProjectPath(input.path);
			if (typeof path !== 'string') return path;
			const record = await readText(path, host);
			if (!('content' in record)) return record;
			if (record.contentSha256 !== input.expectedSha256) {
				return failure('conflict', 'File content changed before deletion; read it again', {
					retry: { action: 'read_project_files', path, actualSha256: record.contentSha256 },
				});
			}
			const confirmation = await readText(path, host);
			if (!('content' in confirmation)) return confirmation;
			if (confirmation.fileId !== record.fileId || (targetId && targetId !== record.fileId) || confirmation.contentSha256 !== record.contentSha256) {
				return failure('conflict', 'File content changed while preparing deletion; read it again', {
					retry: { action: 'read_project_files', path, actualSha256: confirmation.contentSha256 },
				});
			}
			const expectedStoredContent = await synchronizeStoredText(confirmation, host);
			if (typeof expectedStoredContent !== 'string') return expectedStoredContent;
			const interrupted = activeError(host, context);
			if (interrupted) return interrupted;
			if (host.coordinate && (path === 'rinspace.yaml' || path===host.entryPoint?.()?.entry))
				return failure('path_forbidden', '不能删除作品清单或编译入口。');
			const review: PatchReceipt = {
				kind: 'delete', round: host.round?.(), id: host.runId + ':' + context.toolCallId, fileId: confirmation.fileId,
				documentId: confirmation.documentId, path, after: '', parts: [{ from: 0, to: 0, insert: expectedStoredContent }],
			};
			host.beforeWrite?.(review);
			const deleted = await dependencies.files.deleteTextFileIfUnchanged(
				confirmation.fileId,
				`/${path}`,
				expectedStoredContent,
			);
			if (deleted.status !== 'updated') {
				return failure('conflict', 'File content or structure changed before deletion; read it again', {
					retry: { action: 'read_project_files', path },
				});
			}
			const origin = new HostDocumentEditOrigin(
				'rinspace-agent',
				`${host.runId}:${context.toolCallId}`,
			);
			if (
				confirmation.documentId &&
				!host.deleteLinkedDocument(confirmation.documentId, path, origin)
			) {
				const rollback = await dependencies.files.restoreTextFileIfDeleted(
					confirmation.fileId,
					`/${path}`,
					expectedStoredContent,
				);
				return failure(
					'workspace_changed',
					rollback.status === 'updated'
						? 'Linked document changed during deletion; the browser deletion was rolled back'
						: 'Linked document changed and the browser deletion could not be rolled back; refresh the project before continuing',
				);
			}
			host.onWrite?.(path, confirmation.contentSha256, null);
			host.onPatch?.(review);
			return {
				ok: true,
				projectId: host.projectId,
				fileId: confirmation.fileId,
				path,
				deletedSha256: confirmation.contentSha256,
				transactionOrigin: origin.operationId,
			};
		},
	});
}

function searchPattern(query: string, caseSensitive: boolean): RegExp {
	const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(escaped, caseSensitive ? 'gu' : 'giu');
}

const unicodeWordCharacter = /[\p{L}\p{M}\p{N}\p{Pc}]/u;

function isWholeWordMatch(line: string, index: number, length: number): boolean {
	const before = Array.from(line.slice(0, index)).at(-1);
	const after = Array.from(line.slice(index + length)).at(0);
	return (
		(before === undefined || !unicodeWordCharacter.test(before)) &&
		(after === undefined || !unicodeWordCharacter.test(after))
	);
}

// Cache only candidate IDs from the broad on-disk scan. Re-read live editor
// and Y.Text candidates every time, including when a previous scan was empty.
class SearchCandidates {
	private revision = '';
	private readonly queries = new Map<string, Set<string>>();

	clear() {
		this.queries.clear();
		this.revision = '';
	}

	async find(query: string, revision: string, signal?: AbortSignal) {
		if (revision !== this.revision) {
			this.queries.clear();
			this.revision = revision;
		}
		const hit = this.queries.get(query);
		if (hit) return hit;
		const service = new SearchService();
		const cancel = () => service.cancel();
		signal?.addEventListener('abort', cancel, { once: true });
		try {
			const rows = await service.search(query, {
				caseSensitive: false, wholeWord: false, useRegex: false,
				includeFilenames: false, includeContent: true,
			});
			const ids = new Set(rows.map(row => row.fileId));
			if (!signal?.aborted && this.revision === revision) {
				if (this.queries.size >= 8) this.queries.clear();
				this.queries.set(query, ids);
			}
			return ids;
		} finally {
			signal?.removeEventListener('abort', cancel);
		}
	}
}

function searchTool(host: RinspaceAgentToolHost, cache: SearchCandidates): AgentTool {
	const index = host.index ?? new WorkIndex(host.projectId);
	return createTool({
		name: 'search_project',
		description: 'Search project text literally by default. Use structure for labels, definitions, citations or macros in chapter order, related for local Chinese mathematical aliases. Inspect matches with read_project_files before editing. Follow next to page.',
		inputSchema: {
			type: 'object', additionalProperties: false, required: ['query'],
			properties: {
				query: { type: 'string', minLength: 1, maxLength: 200 },
				strategy: { type: 'string', enum: ['literal', 'structure', 'related'] },
				path: { type: 'string', maxLength: 1024 },
				caseSensitive: { type: 'boolean' },
				wholeWord: { type: 'boolean' },
				offset: { type: 'integer', minimum: 0 },
				maxResults: { type: 'integer', minimum: 1, maximum: LIMITS.searchMatches },
			},
		},
		executionMode: 'parallel',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 200) {
				return failure('invalid_input', 'query must contain 1-200 characters');
			}
			const query = input.query;
			const offset = boundedInteger(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
			if (offset === null) return failure('invalid_input', 'Invalid offset');
			if ((input.caseSensitive !== undefined && typeof input.caseSensitive !== 'boolean') || (input.wholeWord !== undefined && typeof input.wholeWord !== 'boolean')) {
				return failure('invalid_input', 'Search flags must be booleans');
			}
			const maxResults = boundedInteger(input.maxResults, 50, 1, LIMITS.searchMatches);
			if (maxResults === null) return failure('invalid_input', 'Invalid maxResults');
			let prefix = '';
			if (input.path !== undefined && input.path !== '') {
				const normalized = normalizeAgentProjectPath(input.path);
				if (typeof normalized !== 'string') return normalized;
				if (pathIsPrivate(normalized)) return failure('path_forbidden', `Private path is forbidden: ${normalized}`);
				prefix = normalized;
			}
			const files = await dependencies.files.getAllFiles(false, false, false);
			const metadata = files
				.filter((file) => file.type === 'file')
				.map((file) => ({ file, path: relativePath(file.path) }))
				.filter(({ file, path }) =>
					!file.isBinary && !isBinaryFile(path) && !pathIsPrivate(path) &&
					(!prefix || path === prefix || path.startsWith(`${prefix}/`)),
				);
			const changedAfterIndex = activeError(host, context);
			if (changedAfterIndex) return changedAfterIndex;
			if (metadata.length > LIMITS.indexFiles) {
				return failure('limit_exceeded', 'Project text index exceeds the searchable file limit', {
					limit: LIMITS.indexFiles,
					actual: metadata.length,
					retry: { query, path: prefix || 'narrower/directory' },
				});
			}
			const revision = JSON.stringify(metadata.map(({ file }) => [file.id, file.path, file.lastModified, file.size]));
			if (input.strategy !== undefined && !['literal', 'structure', 'related'].includes(String(input.strategy)))
				return failure('invalid_input', 'Unknown search strategy');
			if (input.strategy === 'structure' || input.strategy === 'related') {
				const source = host.entryPoint?.();
				const editor = host.activeEditor?.();
				if (index.projectId !== host.projectId) return failure('workspace_changed', 'Project changed');
				const snapshot = await index.collect(metadata.filter(m => !m.file.isDeleted &&
					!m.path.split('/').some(p => p.startsWith('.'))), {
					...source, revision, active: editor?.fileId,
					fresh: id => host.readOpenFileContent(id) !== undefined,
					cancelled: () => Boolean(activeError(host, context)),
					read: async path => {
						const item = await readText(path, host);
						return 'content' in item ? item : undefined;
					},
				});
				const changed = activeError(host, context);
				if (changed) return changed;
				if (snapshot) {
					const { more, ...ranked } = rankedEvidence(snapshot, query, input.strategy === 'related',
						maxResults, offset, input.caseSensitive === true, input.wholeWord === true);
					const args = { query, strategy: input.strategy, path: prefix || undefined, maxResults,
						caseSensitive: input.caseSensitive === true, wholeWord: input.wholeWord === true };
					return bound({ ok: true, projectId: host.projectId, query, ...ranked,
						next: more ? { ...args, offset: offset + maxResults } : undefined },
					{ ...args, offset, maxResults: Math.max(1, Math.floor(maxResults / 2)) });
				}
				// Concurrent invalidation discards the old ranking. The literal
				// path below still re-reads each candidate against the live source.
			}
			const indexedIds = await cache.find(query, revision, context.signal);
			const changedAfterSearch = activeError(host, context);
			if (changedAfterSearch) return changedAfterSearch;
			const editor = host.activeEditor?.();
			const candidates = metadata.filter(({ file }) =>
				file.documentId || indexedIds.has(file.id) || file.id === editor?.fileId).sort((a, b) => a.path.localeCompare(b.path));
			const pattern = searchPattern(query, input.caseSensitive === true);
			const results = [];
			let matchCount = 0;
			let more = false;
			let incomplete = 0;
			for (const candidate of candidates) {
				const record = await readText(candidate.path, host);
				const changed = activeError(host, context);
				if (changed) return changed;
				if (!('content' in record)) { incomplete++; continue; }
				const matches = [];
				for (const [lineIndex, line] of record.content.split('\n').entries()) {
					pattern.lastIndex = 0;
					let match: RegExpExecArray | null;
					while ((match = pattern.exec(line)) !== null) {
						if (
							input.wholeWord === true &&
							!isWholeWordMatch(line, match.index, match[0].length)
						) {
							continue;
						}
						matchCount += 1;
						if (matchCount <= offset) continue;
						if (matchCount - offset > maxResults) { more = true; break; }
						matches.push({
							line: lineIndex + 1,
							column: match.index + 1,
							text: line.length <= 800 ? line : `${line.slice(Math.max(0, match.index - 300), match.index + 500)}…`,
						});
					}
					if (more) break;
				}
				if (matches.length) results.push({ fileId: record.fileId, path: record.path, contentSha256: record.contentSha256, matches });
				if (more) break;
			}
			const options = { query, path: prefix || undefined, maxResults,
				caseSensitive: input.caseSensitive === true, wholeWord: input.wholeWord === true };
			const next = more ? { ...options, offset: offset + maxResults } : undefined;
			return bound({
				ok: true, projectId: host.projectId, query, results, next,
				...(incomplete ? { incomplete, notice: 'Some files could not be read. Inspect the project entry and read the relevant path directly.' } : {}),
			}, {
				...options, offset,
				maxResults: Math.max(1, Math.floor(maxResults / 2)),
			});
		},
	});
}

const cleanMessage = (value: string | null | undefined) =>
	value
		? Array.from(safeLog(value))
			.filter((character) => !isControlCharacter(character) || character === '\t' || character === '\n' || character === '\r')
			.join('')
			.slice(0, 2000)
		: null;

function diagnosticsTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'read_compile_diagnostics',
		description: 'Read bounded diagnostics from current LaTeX, Typst and external compiler contexts.',
		inputSchema: { type: 'object', additionalProperties: false, properties: {} },
		executionMode: 'parallel',
		retryable: false,
		execute: async (_input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			const files = (await dependencies.files.getAllFiles(false, false, false))
				.filter((file) => file.type === 'file')
				.map((file) => ({ file, path: relativePath(file.path) }))
				.filter(({ path }) => !pathIsPrivate(path));
			const changedAfterFiles = activeError(host);
			if (changedAfterFiles) return changedAfterFiles;
			const byPath = new Map(files.map((entry) => [entry.path, entry]));
			const sources = [];
			if (host.builds && !(await host.builds.current())) {
				return { ok: true, projectId: host.projectId, stale: true, sources: [],
					notice: '现有诊断未绑定当前版本。编辑模式下请按当前入口重新编译。' };
			}
			const diagnostics = host.builds?.source ? [host.builds.source] : host.getDiagnostics();
			for (const source of diagnostics) {
				const parsed = source.id === 'latex'
					? parseLatexLog(source.log)
					: source.id === 'typst'
						? parseTypstLog(source.log)
						: [...source.log.matchAll(/^(error|warning|info)(?:\[([^\]]+)\])?\s*:\s*(.+)$/gim)].map((match) => ({
							type: match[1].toLowerCase() as 'error' | 'warning' | 'info',
							file: match[2],
							message: match[3],
						}));
				if (parsed.length > LIMITS.diagnostics) {
					return failure('limit_exceeded', 'Compile diagnostics exceed the response limit', {
						limit: LIMITS.diagnostics,
						actual: parsed.length,
						retry: { action: 'fix_highest_priority_diagnostics_first', source: source.id },
					});
				}
				const projected = [];
				for (const item of parsed) {
					let identity: Record<string, unknown> = {};
					if (item.file && !item.file.startsWith('/') && !item.file.includes('\\')) {
						const path = relativePath(item.file);
						let entry = byPath.get(path);
						if (!entry) {
							const sameBase = files.filter((candidate) => candidate.path.split('/').at(-1) === path.split('/').at(-1));
							if (sameBase.length === 1) entry = sameBase[0];
						}
						if (entry) {
							const record = await readText(entry.path, host);
							if ('content' in record) identity = { fileId: record.fileId, path: record.path, contentSha256: record.contentSha256 };
						}
					}
					projected.push({
						type: item.type,
						message: cleanMessage(
							('fullMessage' in item ? item.fullMessage : undefined) || item.message,
						),
						line: 'line' in item ? (item.line ?? null) : null,
						...identity,
					});
				}
				sources.push({ id: source.id, status: source.status, error: cleanMessage(source.error), diagnostics: projected });
			}
			if (host.builds && !(await host.builds.current()))
				return { ok: true, projectId: host.projectId, stale: true, sources: [] };
			return bound({ ok: true, projectId: host.projectId, sources, version: host.builds?.last?.version }, { action: 'request_one_compiler_source' });
		},
	});
}

async function projectComparison(
	comparison: Awaited<ReturnType<typeof gitService.compareFile>>,
): Promise<Record<string, unknown> | null> {
	if (!comparison) return null;
	const leftBytes = typeof comparison.leftContent === 'string' ? byteLength(comparison.leftContent) : comparison.leftContent.byteLength;
	const rightBytes = typeof comparison.rightContent === 'string' ? byteLength(comparison.rightContent) : comparison.rightContent.byteLength;
	const result: Record<string, unknown> = {
		path: comparison.path,
		type: comparison.type,
		isBinary: comparison.isBinary,
		leftBytes,
		rightBytes,
		leftSha256: await sha256(comparison.leftContent),
		rightSha256: await sha256(comparison.rightContent),
	};
	if (!comparison.isBinary && leftBytes + rightBytes <= LIMITS.comparisonBytes) {
		result.before = decodeText(comparison.leftContent);
		result.after = decodeText(comparison.rightContent);
	} else {
		result.contentOmitted = true;
	}
	return result;
}

function gitTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'git_status',
		description: 'Read current-project Git branch, HEAD, changes and bounded text comparisons.',
		inputSchema: {
			type: 'object', additionalProperties: false,
			properties: {
				path: { type: 'string', maxLength: 1024 },
				includeComparisons: { type: 'boolean' },
				maxChanges: { type: 'integer', minimum: 1, maximum: LIMITS.gitChanges },
			},
		},
		executionMode: 'parallel',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || (input.includeComparisons !== undefined && typeof input.includeComparisons !== 'boolean')) {
				return failure('invalid_input', 'Invalid Git status input');
			}
			const maxChanges = boundedInteger(input.maxChanges, 30, 1, LIMITS.gitChanges);
			if (maxChanges === null) return failure('invalid_input', 'Invalid maxChanges');
			let prefix = '';
			if (input.path !== undefined && input.path !== '') {
				const normalized = normalizeAgentProjectPath(input.path);
				if (typeof normalized !== 'string') return normalized;
				if (pathIsPrivate(normalized)) {
					return failure('path_forbidden', `Private path is forbidden: ${normalized}`);
				}
				prefix = normalized;
			}
			if (!(await dependencies.git.isInitialized(host.projectId))) {
				return { ok: true, projectId: host.projectId, initialized: false, branch: null, headOid: null, changes: [] };
			}
			const [branch, headOid, worktreeBaseOid, changes, worktreeChanges] = await Promise.all([
				dependencies.git.getCurrentBranch(host.projectId),
				dependencies.git.getHeadOid(host.projectId),
				dependencies.git.getWorktreeBaseOid(host.projectId),
				dependencies.git.getChanges(host.projectId),
				dependencies.git.getWorktreeChanges(host.projectId),
			]);
			const changed = activeError(host);
			if (changed) return changed;
			const visible = changes
				.map((change) => ({ ...change, path: relativePath(change.path) }))
				.filter((change) =>
					!pathIsPrivate(change.path) &&
					(!prefix || change.path === prefix || change.path.startsWith(`${prefix}/`)),
				);
			const visibleWorktree = worktreeChanges
				.map((change) => ({ ...change, path: relativePath(change.path) }))
				.filter((change) =>
					!pathIsPrivate(change.path) &&
					(!prefix || change.path === prefix || change.path.startsWith(`${prefix}/`)),
				);
			const visiblePaths = new Set([
				...visible.map((change) => change.path),
				...visibleWorktree.map((change) => change.path),
			]);
			if (visiblePaths.size > maxChanges) {
				return failure('limit_exceeded', 'Git changes exceed the response limit', {
					limit: maxChanges,
					actual: visiblePaths.size,
					retry: {
						path: prefix || 'narrower/directory',
						includeComparisons: false,
						maxChanges: Math.min(LIMITS.gitChanges, visiblePaths.size),
					},
				});
			}
			const comparisons = [];
			if (input.includeComparisons !== false) {
				for (const change of visible) {
					const comparison = await dependencies.git.compareFile(
						host.projectId,
						change.path,
						headOid ? { kind: 'commit', oid: headOid } : { kind: 'empty' },
						{ kind: 'worktree' },
					);
					const projected = await projectComparison(comparison);
					if (projected) comparisons.push(projected);
				}
			}
			return bound({
				ok: true,
				projectId: host.projectId,
				initialized: true,
				branch,
				headOid,
				worktreeBaseOid,
				changes: visible,
				worktreeChanges: visibleWorktree,
				comparisons,
			}, { path: prefix || undefined, includeComparisons: false, maxChanges });
		},
	});
}

// The editor owns the transcript. Only pass actionable diagnostics to the agent.
export function compileSummary(result: RinspaceAgentCompileResult) {
	const { compilerId, mainFile, status, outputBytes } = result;
	const brief = (value: string | null) =>
		Array.from(cleanMessage(value?.slice(0, 1024)) ?? '').slice(0, 320).join('');
	const diagnostics = [];
	const seen = new Set<string>();
	if (status === 'error') {
		// Keep the first error as well as the final failure, even on noisy builds.
		const head = result.log.slice(0, 16384).split('\n').slice(0, 128).join('\n');
		const tail = result.log.length > head.length
			? result.log.slice(Math.max(head.length, result.log.length - 16384)).split('\n').slice(-128).join('\n')
			: '';
		const log = head + '\n' + tail;
		const parsed = /\.tex$/i.test(mainFile) ? parseLatexLog(log) : parseTypstLog(log);
		for (const item of parsed) {
			if (item.type !== 'error') continue;
			const file = item.file && !item.file.startsWith('/') && !item.file.includes('\\') &&
				!item.file.split('/').includes('..') && !pathIsPrivate(item.file) ? brief(item.file) : undefined;
			const diagnostic = { type: item.type, file, line: item.line, message: brief(item.message) };
			const key = JSON.stringify(diagnostic);
			if (!diagnostic.message || seen.has(key)) continue;
			seen.add(key);
			diagnostics.push(diagnostic);
			if (diagnostics.length === LIMITS.compileDiagnostics) break;
		}
	}
	return {
		compilerId, mainFile, status, outputBytes, diagnostics,
		error: status === 'error' ? brief(result.error) || null : null,
	};
}

interface CompileGate {
	running: boolean;
	lastStartedAt: number;
}

function compileProjectTool(
	host: RinspaceAgentToolHost,
	gate: CompileGate,
): AgentTool {
	return createTool({
		name: 'compile_project',
		description: 'Run the current project configured TeXlyre compiler or Markdown preview parser and return a bounded real result.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input)) return failure('invalid_input', 'Input must be an object');
			const now = Date.now();
			if (gate.running) {
				return failure('busy', 'A project compilation is already running', {
					retry: { retryAfterMs: LIMITS.compileIntervalMs },
				});
			}
			const elapsed = now - gate.lastStartedAt;
			if (elapsed < LIMITS.compileIntervalMs) {
				return failure('busy', 'Project compilation is rate limited', {
					retry: { retryAfterMs: LIMITS.compileIntervalMs - elapsed },
				});
			}

			gate.running = true;
			gate.lastStartedAt = now;
			try {
				const version = await host.builds?.version();
				const interrupted = activeError(host, context);
				if (interrupted) return interrupted;
				const result = await host.compileProject(context.signal);
				let kept = false;
				try {
					const changed = activeError(host, context);
					if (changed) return changed;
					const summary = compileSummary(result);
					if (host.builds && version) {
						if ((await host.builds.version()) !== version)
							return failure('conflict', '编译期间输入发生变化，已丢弃旧诊断。请从当前入口重新编译。');
						const report = host.builds.save(result, version, summary.diagnostics);
						kept = true;
						const first = summary.diagnostics[0]?.message || summary.error;
						return bound({ ok: true, projectId: host.projectId, ...summary, version,
							firstIssue: first ? diagnosis(first) : undefined,
							appeared: report.appeared.length, resolved: report.resolved.length,
							check: result.compilerId === 'milkdown-preview' ? 'local Markdown preview' : 'build only' },
						{ action: 'read_compile_diagnostics' });
					}
					return bound(
						{ ok: true, projectId: host.projectId, ...summary },
						{ action: 'read_compile_diagnostics' },
					);
				} finally {
					if (!kept) result.preview?.dispose();
				}
			} finally {
				gate.running = false;
			}
		},
	});
}

function createGitCommitTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'create_git_commit',
		description: 'Commit only this task’s own persisted changes. If unrelated or mixed edits are present, leave them untouched and ask the author to review in Git. Never overwrite them to make a commit.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['message'],
			properties: {
				message: { type: 'string', minLength: 1, maxLength: 500 },
			},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isRecord(input) || typeof input.message !== 'string') {
				return failure('invalid_input', 'A commit message is required');
			}
			const message = input.message.trim();
			if (!message || byteLength(message) > 2000) {
				return failure('invalid_input', 'Commit message must contain 1 to 2000 UTF-8 bytes');
			}
			const oid = await host.createGitCommit(message);
			const changed = activeError(host);
			if (changed) return changed;
			return {
				ok: true,
				projectId: host.projectId,
				commitOid: oid,
				message,
			};
		},
	});
}

function pushGitCommitsTool(host: RinspaceAgentToolHost): AgentTool {
	return createTool({
		name: 'push_git_commits',
		description: 'Push approved local commits to the configured project repository. The host replaces all input with a fresh immutable preview before requesting approval.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			properties: {},
		},
		executionMode: 'sequential',
		retryable: false,
		execute: async (input: unknown, context) => {
			const inactive = activeError(host, context);
			if (inactive) return inactive;
			if (!isGitPushPreview(input)) {
				return failure('invalid_input', 'Push requires a fresh host-generated approval preview');
			}
			const summary = await host.pushGitCommits(input);
			const changed = activeError(host);
			if (changed) return changed;
			return { ok: true, projectId: host.projectId, ...summary };
		},
	});
}

// Local secondary check for a single quoted edit target. Do not send any
// additional content to the model or run a full-text scan for ordinary edits.
async function duplicateChapterTitle(host: RinspaceAgentToolHost, title: string) {
	const source = host.entryPoint?.();
	if (!source?.book || host.references?.outline === false) return false;
	const files = await dependencies.files.getAllFiles(false, false, false);
	const visible = new Set<string>();
	for (const file of files) {
		const path = referencePath(file);
		if (path && !host.references?.exclusions.has(path)) visible.add(path);
	}
	if (!visible.has(source.entry)) return false;
	const root = await readText(source.entry, host);
	if (!('content' in root)) return false;
	const paths = new Set(orderedSources(source.entry, root.content, visible).map(ch => ch.path));
	let matched = false, scanned = 0, bytes = 0;
	for (const path of paths) {
		if (activeError(host) || ++scanned > LIMITS.list || bytes > LIMITS.fileBytes * 4) break;
		if (!visible.has(path) || host.references?.exclusions.has(path)) continue;
		const file = await readText(path, host);
		if (!('content' in file)) continue;
		bytes += file.bytes;
		if (!hasHeading(path, file.content, title)) continue;
		if (matched) return true;
		matched = true;
	}
	return false;
}

export function createRinspaceAgentTools(host: RinspaceAgentToolHost): RinspaceAgentToolSet {
	const compileGate: CompileGate = { running: false, lastStartedAt: 0 };
	const cache = new SearchCandidates();
	const tools = [
		listTool(host),
		readTool(host),
		searchTool(host, cache),
		diagnosticsTool(host),
		gitTool(host),
		compileProjectTool(host, compileGate),
		patchTool(host),
		createFileTool(host),
		renameFileTool(host),
		deleteFileTool(host),
		createGitCommitTool(host),
		pushGitCommitsTool(host),
	];
	return {
		tools,
		workspace: async () => {
			if (activeError(host)) throw new Error('项目已切换，无法继续原任务。');
			cache.clear();
			const editor = host.activeEditor?.();
			const files = await dependencies.files.getAllFiles(false, false, false).catch(() => []);
			if (activeError(host)) throw new Error('项目已切换，无法继续原任务。');
			const source = host.entryPoint?.();
			if (!source) return projectOutline(files, editor);
			const { entry, book } = source;
			const visible = !entry.split('/').some(part => part.startsWith('.')) &&
				normalizeAgentProjectPath(entry) === entry && files.some(file => relativePath(file.path) === entry);
			if (!visible) return projectOutline(files, editor);
			const root = book ? await readText(entry, host).catch(() => undefined) : undefined;
			if (activeError(host)) throw new Error('项目已切换，无法继续原任务。');
			return projectOutline(files, editor, { entry, body: root && 'content' in root ? root.content : undefined });
		},
		afterTool: ({ result, tool, durationMs }) => {
			host.trace?.tool(tool.name, durationMs);
			const output = result.output;
			if (sensitiveData(output)) {
				host.journal?.add('after','private');
				return { result: { ...result, isError: true, output: failure('path_forbidden', privateNotice) } };
			}
			const failed = result.isError === true || (isRecord(output) && (output.ok === false || output.status === 'error'));
			host.journal?.add('after',failed?'invalid':'ok');
			return { result: { ...result, isError: failed } };
		},
		policies: Object.fromEntries(
			tools.map((tool) => [
				tool.name,
				{ enabled: true, autoApprove: tool.name !== 'push_git_commits' },
			]),
		),
		beforeTool: async (context) => {
			const inactive = activeError(host);
			if (inactive) return { skip: true, reason: inactive.error.message };
			const denied = guard(host.journal,'before',context.input,()=>host.checkAction?.(context.tool.name, context.input));
			if (denied) return { skip: true, reason: denied };
			const title = host.singularTitle?.();
			if (title && ['apply_project_patch', 'create_project_file', 'rename_project_file', 'delete_project_file',
				'create_git_commit', 'push_git_commits'].includes(context.tool.name)) {
				if (await duplicateChapterTitle(host, title)) {
					return { skip: true, reason: '不同章节含有同名标题，本次没有执行。只列章名和简短内容区别，请用户选择，不列路径，不要重试写入。' };
				}
				if (activeError(host) || host.hasCorrection?.()) return { skip: true, reason: '项目或要求已变化' };
			}
			if (context.tool.name !== 'push_git_commits') return host.permissions?.requires(context.tool.name,context.input)
				? {policy:{enabled:true,autoApprove:false}} : undefined;
			try {
				const preview = await host.prepareGitPush();
				const changed = activeError(host);
				if (changed) return { skip: true, reason: changed.error.message };
				if (preview.commits.length === 0) {
					return { skip: true, reason: 'There are no local commits to Push' };
				}
				return {
					input: preview,
					policy: { enabled: true, autoApprove: false },
				};
			} catch (error) {
				return {
					skip: true,
					reason: error instanceof Error ? error.message : 'Push preview failed',
				};
			}
		},
	};
}

// An explicit local refactor does not grant the model permission to commit.
export async function inspectWorkspace(host: RinspaceAgentToolHost, target?: string) {
	const index = host.index;
	if (activeError(host) || !index || index.projectId !== host.projectId) throw new Error('项目已切换。');
	const files = await dependencies.files.getAllFiles(false, false, false);
	if (target !== undefined && (normalizeAgentProjectPath(target) !== target || writablePathError(target) ||
		isBinaryFile(target) || pathIsPrivate(target) || files.some(f => !f.isDeleted && relativePath(f.path) === target)))
		throw new Error('目标文件无效或已存在。');
	const candidates = files.flatMap(file => {
		const path = referencePath(file);
		return path && !path.split('/').some(part => part.startsWith('.')) ? [{ file, path }] : [];
	});
	if (candidates.length > LIMITS.indexFiles) throw new Error('项目超过批量修改范围。');
	const snapshot = await index.collect(candidates, {
		...host.entryPoint?.(), active: host.activeEditor?.()?.fileId,
		revision: JSON.stringify(candidates.map(({ file }) => [file.id, file.path, file.lastModified, file.size])),
		fresh: id => host.readOpenFileContent(id) !== undefined, cancelled: () => Boolean(activeError(host)),
		read: async path => {
			const record = await readText(path, host);
			return 'content' in record ? record : undefined;
		},
	});
	if (!snapshot || activeError(host)) throw new Error('项目已变化，请重新预览。');
	return snapshot;
}

export async function prepareRename(host: RinspaceAgentToolHost, mode: RenameMode, from: string, to: string) {
	const snapshot = await inspectWorkspace(host, mode === 'file' ? to : undefined);
	return renameProposal(snapshot, mode, from, to);
}

export async function relatedEdits(host: RinspaceAgentToolHost, path: string, change: { from: string; to: string }) {
	return linkedEdits(await inspectWorkspace(host), path, change);
}

export async function applyRelated(host: RinspaceAgentToolHost, linked: LinkedEdit, change: { from: string; to: string }) {
	const hits = await relatedEdits(host, linked.definition, change);
	if (!hits.some(hit => JSON.stringify(hit) === JSON.stringify(linked))) throw new Error('引用已变化。');
	const { fileId, path, expectedSha256, edits } = linked.item;
	const result = await patchTool({ ...host, onWrite: host.onLocalWrite }, fileId).execute({ path, expectedSha256, edits },
		{ agentId: 'local-review', iteration: 0, toolCallId: nanoid() });
	if (!isRecord(result) || result.ok !== true) throw new Error('引用未更新。');
}

export async function applyRename(host: RinspaceAgentToolHost, mode: RenameMode, from: string, to: string, previous: RenameProposal) {
	const current = await prepareRename(host, mode, from, to);
	if (current.problems.length || JSON.stringify(current) !== JSON.stringify(previous))
		throw new Error('预览后内容已有变化，请重新检查范围。');
	const task = { ...host, round: () => host.runId, onWrite: host.onLocalWrite };
	return applyBatch(current.items, async item => {
		if (activeError(task)) return false;
		const context = { agentId: 'local-review', iteration: 0, toolCallId: nanoid() };
		const { path, expectedSha256, edits, newPath, fileId } = item;
		const result = newPath
			? await renameFileTool(task, fileId).execute({ path, expectedSha256, newPath }, context)
			: await patchTool(task, fileId).execute({ path, expectedSha256, edits }, context);
		return isRecord(result) && result.ok === true;
	});
}

// The user accepted a preview in the editor. Reuse the same file identity,
// content and collaboration checks as a normal patch, never a model offset.
export async function applyInlineEdit(host: RinspaceAgentToolHost,
	target: import('./RinspaceAgentInline').InlineTarget, replace: boolean, replacement: string) {
	if (!target.valid() || !target.writable()) throw new Error('选区已变化或只读。');
	const doc = target.view.state.doc;
	const from = replace ? target.from : target.to;
	const start = doc.lineAt(from);
	const end = doc.lineAt(target.to);
	const edit = { startLine: start.number, startColumn: from - start.from + 1,
		endLine: end.number, endColumn: target.to - end.from + 1, replacement };
	const expectedSha256 = await sha256(target.source);
	let writing = false;
	const isolated = { ...host, onWrite: host.onLocalWrite, round: () => host.runId,
		isActive: () => host.isActive() && (writing || target.valid() && target.writable()),
		beforeWrite: (receipt: PatchReceipt) => {
			if (!target.valid()) throw new Error('选区已变化。');
			writing = true;
			host.beforeWrite?.(receipt);
		} };
	const result = await patchTool(isolated, target.fileId).execute({
		path: target.path, expectedSha256, edits: [edit],
	}, { agentId: 'local-review', iteration: 0, toolCallId: nanoid() });
	if (!isRecord(result) || result.ok !== true) throw new Error('未确认更改。请核对当前正文和作品格式。');
}


export async function inspectManuscript(host: RinspaceAgentToolHost, target: import('./RinspaceAgentAudit').AuditTarget) {
	const { auditWorkspace, changedLines, scopeLines } = await import('./RinspaceAgentAudit');
	const index = await inspectWorkspace(host);
	if (target.kind !== 'changes') {
		const ref = target.ref;
		const file = ref && index.articles.get(ref.path);
		if (!ref || !file || (ref.fileId && ref.fileId !== file.fileId)) throw new Error('无法读取原文件。');
		const result = await readText(ref.path, host);
		if (!('content' in result) || result.contentSha256 !== file.contentSha256 || activeError(host))
			throw new Error('版本已变化，请重新核对。');
		return auditWorkspace(index, target, scopeLines(target, result.content));
	}
	const git = dependencies.git;
	if (!await git.isInitialized(host.projectId)) throw new Error('尚未初始化 Git。');
	const head = await git.getHeadOid(host.projectId);
	const changes = await git.getChanges(host.projectId);
	if (changes.length > LIMITS.gitChanges || !changes.length) throw new Error('没有可核对的差异，或文件过多。');
	const lines = new Map<string, Set<number>>();
	let skipped = 0;
	for (const item of changes) {
		const path = relativePath(item.path);
		if (activeError(host)) throw new Error('项目已切换。');
		const indexed = index.articles.get(path);
		if (pathIsPrivate(path) || !indexed) { skipped++; continue; }
		const comparison = await git.compareFile(host.projectId, path, head ? { kind: 'commit', oid: head } : { kind: 'empty' }, { kind: 'worktree' });
		const value = await projectComparison(comparison);
		if (!value || typeof value.before !== 'string' || typeof value.after !== 'string' ||
			value.rightSha256 !== indexed.contentSha256) { skipped++; continue; }
		lines.set(path, changedLines(value.before, value.after));
	}
	if (await git.getHeadOid(host.projectId) !== head || activeError(host)) throw new Error('Git 版本已变化。');
	return auditWorkspace(index, target, lines, skipped);
}


export async function compareReview(host: RinspaceAgentToolHost, path: string, line: number, base: string, head: string) {
	const { threeWayAt } = await import('./RinspaceAgentCollaboration');
	if (normalizeAgentProjectPath(path) !== path || pathIsPrivate(path) || isBinaryFile(path) || activeError(host)) throw new Error('文件不可用。');
	const from = async (oid: string) => {
		const value = await dependencies.git.compareFile(host.projectId, path, { kind: 'empty' }, { kind: 'commit', oid });
		if (!value || typeof value.rightContent !== 'string' || value.rightContent.length > 512000) return;
		return value.rightContent;
	};
	const original = await from(base).catch(() => undefined);
	const incoming = await from(head);
	const local = await readText(path, host);
	if (incoming === undefined || !('content' in local) || activeError(host)) throw new Error('缺少本地版本。');
	return { ...threeWayAt(original, incoming, local.content, line), digest: local.contentSha256, id: local.fileId };
}
