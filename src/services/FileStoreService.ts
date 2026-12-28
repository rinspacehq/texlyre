// src/services/FileStoreService.ts
import { type IDBPDatabase, openDB } from 'idb';
import { nanoid } from 'nanoid';

import { t } from '@/i18n';
import { createNamedLogger } from '@/logging';
import type { FileNode } from '../types/files';
import { getMimeType, isBinaryFile, toArrayBuffer } from '../utils/fileUtils';
import {
	type FileConflict,
	mergeResolutionService,
} from './MergeResolutionService';
import {
	FileOperationCancelledError,
	fileConflictPromptService,
} from './FileConflictPromptService';
import { fileHandlerService } from './FileHandlerService';
import { isQuotaExceededError, quotaService } from './QuotaService';

const moduleLog = createNamedLogger('FileStoreService');

export interface FileStorageChange {
	kind: 'content' | 'structure';
	fileId?: string;
	filePath?: string;
	size?: number;
	lastModified?: number;
}

export interface LocalWriteBaselineRecord {
	fileId: string;
	path: string;
	content: string | ArrayBuffer | null;
}

export type ConditionalFileContentUpdate =
	| { status: 'updated'; file: FileNode }
	| { status: 'conflict' }
	| { status: 'not-found' };

export type ConditionalFileCreate =
	| { status: 'created'; file: FileNode }
	| { status: 'conflict' };

export type ConditionalFileStructureUpdate =
	| { status: 'updated'; file: FileNode }
	| { status: 'conflict' }
	| { status: 'not-found' };

type FileStorageListener = (change: FileStorageChange) => void;
const listeners: FileStorageListener[] = [];

export const fileStorageEventEmitter = {
	onChange(listener: FileStorageListener) {
		listeners.push(listener);
		return () => {
			const index = listeners.indexOf(listener);
			if (index > -1) {
				listeners.splice(index, 1);
			}
		};
	},
	emitChange(change: FileStorageChange = { kind: 'structure' }) {
		for (const listener of listeners) {
			listener(change);
		}

		if (change.kind === 'structure') {
			document.dispatchEvent(new CustomEvent('refresh-file-tree'));
		} else {
			document.dispatchEvent(
				new CustomEvent<FileStorageChange>('file-content-changed', {
					detail: change,
				}),
			);
		}
	},
};

export class FileStoreService {
	public db: IDBPDatabase | null = null;
	private readonly DB_PREFIX = 'texlyre-project-';
	private readonly FILES_STORE = 'files';
	private readonly LOCAL_WRITE_BASELINES_STORE = 'local-write-baselines';
	private readonly DB_VERSION = 2;
	private projectId = '';
	private contentCache = new Map<string, string | ArrayBuffer | null>();

	getCurrentProjectId(): string {
		return this.projectId;
	}

	private requireDb(): IDBPDatabase {
		if (!this.db) {
			throw new Error(t('File storage is not initialized'));
		}
		return this.db;
	}

	private assertDeletionScope(db: IDBPDatabase, projectId: string): void {
		if (this.db !== db || this.projectId !== projectId) {
			throw new Error(t('Project changed during deletion. Browser copies have been retained.'));
		}
	}

	setProjectId(projectId: string): void {
		this.projectId = projectId;
	}

	async initialize(docUrl?: string): Promise<void> {
		try {
			if (docUrl) {
				const hash = docUrl.split(':').pop() || '';
				const newProjectId = hash;

				if (this.projectId !== newProjectId) {
					await this.cleanup();
					this.setProjectId(newProjectId);
				}
			}

			if (!this.projectId) {
				throw new Error(t('Project ID not set'));
			}

			if (this.db && this.isConnectedToProject(this.projectId)) {
				return;
			}

			if (this.db) {
				this.db.close();
				this.db = null;
			}

			this.contentCache.clear();

			const dbName = `${this.DB_PREFIX}${this.projectId}`;

			this.db = await openDB(dbName, this.DB_VERSION, {
				upgrade: (db, _oldVersion) => {
					if (!db.objectStoreNames.contains(this.FILES_STORE)) {
						const store = db.createObjectStore(this.FILES_STORE, {
							keyPath: 'id',
						});
						store.createIndex('path', 'path', { unique: false });
					}
					if (
						!db.objectStoreNames.contains(this.LOCAL_WRITE_BASELINES_STORE)
					) {
						db.createObjectStore(this.LOCAL_WRITE_BASELINES_STORE, {
							keyPath: 'fileId',
						});
					}
				},
			});

			moduleLog.info(`Initialized for project: ${this.projectId}`);
		} catch (error) {
			moduleLog.error('Failed to initialize file storage:', error);
			throw error;
		}
	}

	private getContentSize(file: FileNode): number {
		if (file.type !== 'file' || file.content === undefined) return 0;
		if (typeof file.size === 'number') return file.size;
		if (typeof file.content === 'string') return new Blob([file.content]).size;
		if (file.content instanceof ArrayBuffer) return file.content.byteLength;
		return 0;
	}

	private async guardWrite<T>(operation: () => Promise<T>): Promise<T> {
		try {
			const result = await operation();
			quotaService.markStale();
			return result;
		} catch (error) {
			if (isQuotaExceededError(error)) {
				quotaService.markStale();
				throw new Error(t('Not enough browser storage to save these files'), { cause: error });
			}
			throw error;
		}
	}

	async autoSanitizeDuplicates(): Promise<{
		removed: number;
		kept: number;
	} | null> {
		if (!this.projectId) return null;
		if (!this.db) await this.initialize();

		const allFiles = await this.getAllFiles(true);
		const pathGroups: Record<string, FileNode[]> = {};

		// Group files by path
		for (const file of allFiles) {
			if (!pathGroups[file.path]) {
				pathGroups[file.path] = [];
			}
			pathGroups[file.path].push(file);
		}

		// Check if there are any duplicates
		const duplicatePaths = Object.entries(pathGroups).filter(
			([_, files]) => files.length > 1,
		);

		if (duplicatePaths.length === 0) {
			return null; // No duplicates found
		}

		let removedCount = 0;
		let keptCount = 0;

		const tx = this.requireDb().transaction(this.FILES_STORE, 'readwrite');
		const store = tx.objectStore(this.FILES_STORE);

		try {
			for (const [path, duplicates] of duplicatePaths) {
				const fileToKeep = this.selectBestDuplicate(duplicates);
				const filesToRemove = duplicates.filter((f) => f.id !== fileToKeep.id);

				moduleLog.info(
					`Auto-fixing ${duplicates.length} duplicates for path: ${path}`,
				);

				// Remove duplicates
				for (const duplicate of filesToRemove) {
					await store.delete(duplicate.id);
					removedCount++;
				}

				keptCount++;
			}

			await tx.done;
			fileStorageEventEmitter.emitChange();

			return { removed: removedCount, kept: keptCount };
		} catch (error) {
			tx.abort();
			moduleLog.error('Error during auto-sanitization:', error);
			throw error;
		}
	}

	private selectBestDuplicate(duplicates: FileNode[]): FileNode {
		const nonDeleted = duplicates.filter((f) => !f.isDeleted);
		const candidates = nonDeleted.length > 0 ? nonDeleted : duplicates;

		return candidates.reduce((best, current) => {
			// Prefer non-deleted
			if (!best.isDeleted && current.isDeleted) return best;
			if (best.isDeleted && !current.isDeleted) return current;

			// Prefer files with content
			const bestHasContent =
				best.content &&
				((typeof best.content === 'string' && best.content.length > 0) ||
					(best.content instanceof ArrayBuffer && best.content.byteLength > 0));
			const currentHasContent =
				current.content &&
				((typeof current.content === 'string' && current.content.length > 0) ||
					(current.content instanceof ArrayBuffer &&
						current.content.byteLength > 0));

			if (bestHasContent && !currentHasContent) return best;
			if (!bestHasContent && currentHasContent) return current;

			// Prefer linked files
			if (best.documentId && !current.documentId) return best;
			if (!best.documentId && current.documentId) return current;

			// Prefer most recently modified
			return (current.lastModified || 0) > (best.lastModified || 0)
				? current
				: best;
		});
	}

	private async validateLinkedFileOperation(
		file: FileNode,
		operation: 'delete' | 'overwrite' | 'rename',
	): Promise<boolean> {
		if (!file.documentId) return true;

		if (operation === 'delete' || operation === 'overwrite') {
			const confirmation =
				await fileConflictPromptService.confirmLinkedFileAction(
					file,
					operation,
				);

			if (confirmation === 'cancel') {
				throw new FileOperationCancelledError();
			}

			if (confirmation === 'show-unlink-dialog') {
				const unlinkConfirmation =
					await fileConflictPromptService.confirmUnlink(file);
				if (unlinkConfirmation === 'confirm') {
					file.documentId = undefined;
					await this.storeFile(file, { showConflictDialog: false });
					return true;
				}
				throw new FileOperationCancelledError();
			}
		}

		return true;
	}

	private async resolveMerge(
		existingFile: FileNode,
		newFile: FileNode,
	): Promise<FileNode | null> {
		const conflict: FileConflict = {
			path: newFile.path,
			isBinary: isBinaryFile(newFile.path),
			baseContent: undefined,
			localContent: newFile.content ?? '',
			remoteContent: existingFile.content ?? '',
		};
		const resolutions = await mergeResolutionService.resolveConflicts(
			[conflict],
			{ keepLocal: t('Keep New'), keepRemote: t('Keep Existing') },
		);
		if (!resolutions) return null;

		const resolution = resolutions.get(newFile.path);
		if (!resolution || resolution.action === 'keep-remote') return null;

		const merged: FileNode = { ...newFile, id: existingFile.id };
		if (resolution.action === 'merged') {
			merged.content = resolution.content;
			merged.size =
				typeof resolution.content === 'string'
					? new Blob([resolution.content]).size
					: toArrayBuffer(resolution.content).byteLength;
		}
		return merged;
	}

	private async resolveMergeAll(
		pairs: { existing: FileNode; new: FileNode }[],
	): Promise<Map<string, FileNode> | null> {
		if (pairs.length === 0) return new Map();

		const conflicts: FileConflict[] = pairs.map((p) => ({
			path: p.new.path,
			isBinary: isBinaryFile(p.new.path),
			baseContent: undefined,
			localContent: p.new.content ?? '',
			remoteContent: p.existing.content ?? '',
		}));

		const resolutions = await mergeResolutionService.resolveConflicts(
			conflicts,
			{ keepLocal: t('Keep New'), keepRemote: t('Keep Existing') },
		);
		if (!resolutions) return null;

		const results = new Map<string, FileNode>();
		for (const { existing, new: newFile } of pairs) {
			const resolution = resolutions.get(newFile.path);
			if (!resolution || resolution.action === 'keep-remote') continue;

			const merged: FileNode = { ...newFile, id: existing.id };
			if (resolution.action === 'merged') {
				merged.content = resolution.content;
				merged.size =
					typeof resolution.content === 'string'
						? new Blob([resolution.content]).size
						: toArrayBuffer(resolution.content).byteLength;
			}
			results.set(newFile.path, merged);
		}
		return results;
	}

	async storeFile(
		file: FileNode,
		options?: { showConflictDialog?: boolean; preserveTimestamp?: boolean },
	): Promise<string> {
		if (!this.db) await this.initialize();

		const targetDb = this.requireDb();
		const showDialog = options?.showConflictDialog ?? true;
		const preserveTimestamp = options?.preserveTimestamp ?? false;

		if (!file.isDeleted) {
			file.isDeleted = false;
		}

		if (file.type === 'file' && file.content !== undefined) {
			file.size =
				typeof file.content === 'string'
					? new Blob([file.content]).size
					: file.content instanceof ArrayBuffer
						? file.content.byteLength
						: 0;
		}

		await quotaService.ensureSpace(this.getContentSize(file));

		if (!preserveTimestamp) {
			file.lastModified = Date.now();
		}

		// A parallel Git checkout can discover a missing parent in several
		// writes. Resolve its identity and upsert it in one transaction.
		if (!showDialog && file.type === 'directory' && !file.isDeleted) {
			await this.guardWrite(async () => {
				if (this.db !== targetDb) throw new Error(t('Workspace changed'));
				const tx = targetDb.transaction(this.FILES_STORE, 'readwrite');
				const entries: FileNode[] = await tx.store.index('path').getAll(file.path);
				const current = entries.find(entry => !entry.isDeleted) ?? entries.find(entry => entry.type === 'directory');
				if (current?.type === 'file') throw new Error(t('A file already exists at this path.'));
				file.id = current?.id ?? file.id;
				file.createdAt = current?.createdAt ?? file.createdAt ?? file.lastModified;
				await tx.store.put(file);
				await tx.done;
			});
			await fileHandlerService.mirrorFiles([file]);
			fileStorageEventEmitter.emitChange();
			return file.id;
		}

		const existingFile = await this.getFileByPath(file.path, true);

		file.createdAt =
			existingFile?.createdAt ?? file.createdAt ?? file.lastModified;

		if (showDialog) {
			if (
				existingFile &&
				!existingFile.isDeleted &&
				existingFile.type === 'file' &&
				file.type === 'file'
			) {
				if (existingFile.documentId) {
					await this.validateLinkedFileOperation(existingFile, 'overwrite');
				}

				const resolution = await fileConflictPromptService.resolveConflict(
					existingFile,
					file,
				);

				switch (resolution) {
					case 'cancel':
						throw new FileOperationCancelledError();

					case 'keep-both':
						file = await this.createUniqueFile(file);
						break;

					case 'merge': {
						const merged = await this.resolveMerge(existingFile, file);
						if (!merged) {
							throw new FileOperationCancelledError();
						}
						file = merged;
						await this.db?.delete(this.FILES_STORE, existingFile.id);
						break;
					}

					case 'overwrite':
						await this.db?.delete(this.FILES_STORE, existingFile.id);
						break;
				}
			} else if (existingFile && !existingFile.isDeleted) {
				file.id = existingFile.id;
			} else if (existingFile?.isDeleted) {
				file.id = existingFile.id;
				file.isDeleted = false;
			}
		} else if (existingFile) {
			file.id = existingFile.id;
			if (existingFile.isDeleted && file.isDeleted === undefined) {
				file.isDeleted = false;
			}
			await this.db?.delete(this.FILES_STORE, existingFile.id);
		}
		await this.guardWrite(async () => {
			await this.db?.put(this.FILES_STORE, file);
		});
		const previousDiskContent = existingFile && !existingFile.isDeleted && existingFile.path === file.path ? existingFile.content : undefined;
		await fileHandlerService.mirrorFiles([file], previousDiskContent === undefined ? undefined : new Map([[file.id, previousDiskContent]]));
		fileStorageEventEmitter.emitChange();
		return file.id;
	}

	async getFile(id: string): Promise<FileNode | undefined> {
		if (!this.db) await this.initialize();
		return this.db?.get(this.FILES_STORE, id);
	}

	async getFilesByIds(ids: string[]): Promise<FileNode[]> {
		if (!this.db) await this.initialize();
		if (!this.db) return [];

		const tx = this.db.transaction(this.FILES_STORE, 'readonly');
		const store = tx.objectStore(this.FILES_STORE);
		const files: FileNode[] = [];

		await Promise.all(
			ids.map((id) =>
				store.get(id).then((file) => {
					if (file) {
						files.push(file);
					}
				}),
			),
		);

		return files;
	}

	async batchStoreFiles(
		files: FileNode[],
		options?: {
			showConflictDialog?: boolean;
			preserveTimestamp?: boolean;
			preserveDeletionStatus?: boolean;
		},
	): Promise<string[]> {
		if (!this.db) await this.initialize();

		await quotaService.ensureSpace(
			files.reduce((total, file) => total + this.getContentSize(file), 0),
		);

		const showDialog = options?.showConflictDialog ?? true;
		const preserveTimestamp = options?.preserveTimestamp ?? false;
		const preserveDeletionStatus = options?.preserveDeletionStatus ?? false;
		const storedIds: string[] = [];
		const filesToStore: FileNode[] = [];
		const existingByPath = new Map<string, FileNode | undefined>();

		const conflicts: { existing: FileNode; new: FileNode }[] = [];

		if (showDialog) {
			for (const file of files) {
				const existingFile = await this.getFileByPath(file.path, true);
				if (
					existingFile &&
					!existingFile.isDeleted &&
					existingFile.id !== file.id &&
					existingFile.type === 'file' &&
					file.type === 'file'
				) {
					conflicts.push({ existing: existingFile, new: file });
				}
			}
		}

		let batchResolution:
			| 'overwrite-all'
			| 'merge-all'
			| 'keep-both-all'
			| 'cancel-all'
			| null = null;
		let mergeAllResults: Map<string, FileNode> | null = null;

		for (let i = 0; i < files.length; i++) {
			const file = files[i];

			if (file.type === 'file' && file.content !== undefined) {
				file.size =
					typeof file.content === 'string'
						? new Blob([file.content]).size
						: file.content instanceof ArrayBuffer
							? file.content.byteLength
							: 0;
			}

			if (!preserveTimestamp) {
				file.lastModified = Date.now();
			}

			if (!preserveDeletionStatus) {
				file.isDeleted = false;
			}

			const existingFile = await this.getFileByPath(file.path, true);
			existingByPath.set(file.path, existingFile);

			file.createdAt =
				existingFile?.createdAt ?? file.createdAt ?? file.lastModified;

			if (existingFile) {
				if (
					showDialog &&
					!existingFile.isDeleted &&
					existingFile.id !== file.id &&
					existingFile.type === 'file' &&
					file.type === 'file'
				) {
					if (existingFile.documentId) {
						await this.validateLinkedFileOperation(existingFile, 'overwrite');
					}

					let resolution: string;

					if (batchResolution) {
						resolution = batchResolution.replace('-all', '');
					} else if (conflicts.length > 1) {
						const batchResult =
							await fileConflictPromptService.resolveBatchConflict(
								existingFile,
								file,
								conflicts.length,
								conflicts.findIndex(
									(c) => c.existing.path === existingFile.path,
								) + 1,
							);

						if (batchResult.endsWith('-all')) {
							batchResolution = batchResult as
								| 'overwrite-all'
								| 'merge-all'
								| 'keep-both-all'
								| 'cancel-all';
							resolution = batchResult.replace('-all', '');
						} else {
							resolution = batchResult;
						}
					} else {
						const singleResult =
							await fileConflictPromptService.resolveConflict(
								existingFile,
								file,
							);
						resolution = singleResult;
					}

					switch (resolution) {
						case 'cancel':
							if (batchResolution === 'cancel-all') {
								return storedIds;
							}
							continue;

						case 'keep-both': {
							const uniqueFile = await this.createUniqueFile(file);
							filesToStore.push(uniqueFile);
							break;
						}

						case 'merge': {
							if (batchResolution === 'merge-all') {
								if (!mergeAllResults) {
									const resolved = await this.resolveMergeAll(conflicts);
									if (!resolved) return storedIds;
									mergeAllResults = resolved;
								}
								const merged = mergeAllResults.get(file.path);
								if (!merged) continue;
								filesToStore.push(merged);
								break;
							}
							const merged = await this.resolveMerge(existingFile, file);
							if (!merged) continue;
							filesToStore.push(merged);
							break;
						}

						case 'overwrite':
							file.id = existingFile.id;
							filesToStore.push(file);
							break;
					}
				} else {
					file.id = existingFile.id;
					if (existingFile.isDeleted && !preserveDeletionStatus) {
						file.isDeleted = false;
					}
					filesToStore.push(file);
				}
			} else {
				filesToStore.push(file);
			}
		}

		if (filesToStore.length > 0) {
			await this.guardWrite(async () => {
				const tx = this.requireDb().transaction(this.FILES_STORE, 'readwrite');
				const store = tx.objectStore(this.FILES_STORE);
				const requests: Array<Promise<IDBValidKey>> = [];
				try {
					// Queue the complete batch in the active transaction before yielding.
					for (const file of filesToStore) requests.push(store.put(file));
					await Promise.all([...requests, tx.done]);
					storedIds.push(...filesToStore.map((file) => file.id));
				} catch (error) {
					// A synchronous cloning failure must not commit already queued files.
					try { tx.abort(); } catch { /* Transaction may already have aborted. */ }
					await Promise.allSettled([...requests, tx.done]);
					throw error;
				}
			});
			const originals = new Map<string, string | ArrayBuffer>();
			for (const candidate of filesToStore) {
				const existing = existingByPath.get(candidate.path);
				const previous = existing?.isDeleted ? undefined : existing?.content;
				if (previous !== undefined) originals.set(candidate.id, previous);
			}
			await fileHandlerService.mirrorFiles(filesToStore, originals);

			const structureChanged = filesToStore.some((file) => {
				const existing = existingByPath.get(file.path);
				return (
					!existing ||
					existing.id !== file.id ||
					existing.type !== 'file' ||
					file.type !== 'file' ||
					Boolean(existing.isDeleted) !== Boolean(file.isDeleted) ||
					existing.name !== file.name ||
					existing.documentId !== file.documentId ||
					existing.mimeType !== file.mimeType ||
					existing.isBinary !== file.isBinary ||
					existing.excludeFromSync !== file.excludeFromSync ||
					Boolean(existing.launchHandle) !== Boolean(file.launchHandle)
				);
			});

			if (structureChanged) {
				fileStorageEventEmitter.emitChange();
			} else {
				const changedFiles = filesToStore.filter(
					(file) => !file.excludeFromSync,
				);
				if (changedFiles.length > 0) {
					const changedFile =
						changedFiles.length === 1 ? changedFiles[0] : undefined;
					fileStorageEventEmitter.emitChange({
						kind: 'content',
						fileId: changedFile?.id,
						filePath: changedFile?.path,
						size: changedFile?.size,
						lastModified: changedFile?.lastModified,
					});
				}
			}
		}

		return storedIds;
	}

	async batchDeleteFiles(
		fileIds: string[],
		options?: {
			showDeleteDialog?: boolean;
			hardDelete?: boolean;
			allowLinkedFileDelete?: boolean;
		},
	): Promise<void> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const projectId = this.projectId;

		const showDialog = options?.showDeleteDialog ?? true;
		const hardDelete = options?.hardDelete ?? false;
		const allowLinkedFileDelete = options?.allowLinkedFileDelete ?? false;

		const filesToDelete: FileNode[] = [];
		const linkedFiles: FileNode[] = [];

		for (const id of fileIds) {
			const file = await this.getFile(id);
			this.assertDeletionScope(db, projectId);
			if (!file || file.isDeleted) continue;

			if (file.documentId && !allowLinkedFileDelete) {
				linkedFiles.push(file);
			} else {
				filesToDelete.push(file);
			}
		}

		if (linkedFiles.length > 0) {
			for (const file of linkedFiles) {
				await this.validateLinkedFileOperation(file, 'delete');
			}
		}

		if (
			showDialog &&
			filesToDelete.length > 0 &&
			!filesToDelete.some((f) => f.documentId)
		) {
			const confirmation =
				await fileConflictPromptService.confirmBatchDelete(filesToDelete);
			if (confirmation === 'cancel') {
				throw new Error(t('Delete operation cancelled by user'));
			}
		}

		this.assertDeletionScope(db, projectId);
		await fileHandlerService.removeFromDisk(filesToDelete);
		this.assertDeletionScope(db, projectId);

		const tx = db.transaction(this.FILES_STORE, 'readwrite');
		const store = tx.objectStore(this.FILES_STORE);
		const requests: Array<Promise<unknown>> = [];
		try {
			// As in batchStoreFiles, queue every request before yielding so a
			// partial or inactive transaction cannot erase only some drafts.
			for (const file of filesToDelete) {
				requests.push(hardDelete ? store.delete(file.id) : store.put({
					...file,
					isDeleted: true,
					content: undefined,
					lastModified: Date.now(),
					size: 0,
					documentId: allowLinkedFileDelete ? file.documentId : undefined,
				}));
			}
			await Promise.all([...requests, tx.done]);
		} catch (error) {
			try { tx.abort(); } catch { /* Transaction may already have aborted. */ }
			await Promise.allSettled([...requests, tx.done]);
			throw error;
		}

		fileStorageEventEmitter.emitChange();
	}

	async cleanupDirectory(path: string): Promise<void> {
		try {
			const existing = await this.getAllFiles(true, false, false);
			const toCleanup = existing.filter(
				(f) => f.path.startsWith(`${path}/`) && !f.isDeleted,
			);
			if (toCleanup.length > 0) {
				await this.batchDeleteFiles(
					toCleanup.map((f) => f.id),
					{
						showDeleteDialog: false,
						hardDelete: true,
					},
				);
			}
		} catch (error) {
			moduleLog.error(`Error cleaning up ${path}:`, error);
		}
	}

	async batchMoveFiles(
		moveOperations: Array<{
			fileId: string;
			targetPath: string;
			newName?: string;
		}>,
		options?: { showConflictDialog?: boolean },
	): Promise<string[]> {
		if (!this.db) await this.initialize();

		const showDialog = options?.showConflictDialog ?? true;
		const movedIds: string[] = [];

		for (const operation of moveOperations) {
			try {
				const movedId = await this.moveFile(operation, showDialog);
				if (movedId) {
					movedIds.push(movedId);
				}
			} catch (error) {
				moduleLog.error(`Failed to move file ${operation.fileId}:`, error);
			}
		}

		return movedIds;
	}

	private async moveFile(
		operation: { fileId: string; targetPath: string; newName?: string },
		showDialog: boolean,
	): Promise<string | null> {
		const sourceFile = await this.getFile(operation.fileId);
		if (!sourceFile) {
			moduleLog.error(`Source file not found: ${operation.fileId}`);
			return null;
		}

		let newFullPath: string;
		let newName: string;

		if (operation.newName) {
			newName = operation.newName;
			newFullPath =
				operation.targetPath === '/'
					? `/${operation.newName}`
					: `${operation.targetPath}/${operation.newName}`;
		} else {
			const targetEndsWithFileName =
				operation.targetPath.endsWith(`/${sourceFile.name}`) ||
				operation.targetPath === `/${sourceFile.name}`;

			if (
				targetEndsWithFileName ||
				(operation.targetPath !== '/' &&
					!operation.targetPath.endsWith('/') &&
					operation.targetPath.includes('/'))
			) {
				newFullPath = operation.targetPath;
				newName = operation.targetPath.split('/').pop() || sourceFile.name;
			} else {
				newName = sourceFile.name;
				newFullPath =
					operation.targetPath === '/'
						? `/${sourceFile.name}`
						: `${operation.targetPath}/${sourceFile.name}`;
			}
		}

		if (sourceFile.path === newFullPath) {
			return sourceFile.id;
		}

		moduleLog.info(`Moving file from ${sourceFile.path} to ${newFullPath}`);

		const existingFile = await this.getFileByPath(newFullPath, true);
		const filesToDelete: string[] = [];

		if (
			showDialog &&
			existingFile &&
			!existingFile.isDeleted &&
			existingFile.id !== sourceFile.id
		) {
			if (existingFile.documentId) {
				await this.validateLinkedFileOperation(existingFile, 'overwrite');
			}

			const resolution = await fileConflictPromptService.resolveConflict(
				existingFile,
				{ ...sourceFile, path: newFullPath, name: newName },
			);

			switch (resolution) {
				case 'cancel':
					return null;

				case 'keep-both': {
					const uniqueFile = await this.createUniqueFile({
						...sourceFile,
						path: newFullPath,
						name: newName,
					});
					newFullPath = uniqueFile.path;
					newName = uniqueFile.name;
					break;
				}

				case 'overwrite':
					filesToDelete.push(existingFile.id);
					break;
			}
		}

		const newFileId = nanoid();
		const newFile: FileNode = {
			...sourceFile,
			id: newFileId,
			path: newFullPath,
			name: newName,
			lastModified: Date.now(),
			launchHandle: undefined,
		};

		const childrenToMove: Array<{ oldId: string; newFile: FileNode }> = [];
		if (sourceFile.type === 'directory') {
			const allFiles = await this.getAllFiles();
			const children = allFiles.filter((f) =>
				f.path.startsWith(`${sourceFile.path}/`),
			);

			for (const child of children) {
				const relativePath = child.path.substring(sourceFile.path.length);
				const newChildPath = newFullPath + relativePath;
				const newChildId = nanoid();

				childrenToMove.push({
					oldId: child.id,
					newFile: {
						...child,
						id: newChildId,
						path: newChildPath,
						lastModified: Date.now(),
					},
				});
				filesToDelete.push(child.id);
			}
		}

		filesToDelete.push(sourceFile.id);

		const tx = this.requireDb().transaction(this.FILES_STORE, 'readwrite');
		const store = tx.objectStore(this.FILES_STORE);

		try {
			await store.put(newFile);

			for (const childMove of childrenToMove) {
				await store.put(childMove.newFile);
			}

			await tx.done;

			await fileHandlerService.mirrorFiles([
				newFile,
				...childrenToMove.map((childMove) => childMove.newFile),
			]);

			await this.batchDeleteFiles(filesToDelete, {
				showDeleteDialog: false,
				hardDelete: false,
				allowLinkedFileDelete: true,
			});

			moduleLog.info(
				`Successfully moved file from ${sourceFile.path} to ${newFullPath}`,
			);

			return newFileId;
		} catch (error) {
			moduleLog.error(
				`Transaction failed for moving ${sourceFile.path} to ${newFullPath}:`,
				error,
			);
			tx.abort();
			throw error;
		}
	}

	async batchUnlinkFiles(
		fileIds: string[],
		options?: { showUnlinkDialog?: boolean },
	): Promise<void> {
		if (!this.db) await this.initialize();

		const showDialog = options?.showUnlinkDialog ?? true;
		const filesToUnlink: FileNode[] = [];

		for (const fileId of fileIds) {
			const file = await this.getFile(fileId);
			if (file?.documentId) {
				filesToUnlink.push(file);
			}
		}

		if (filesToUnlink.length === 0) return;

		if (showDialog) {
			const confirmation =
				await fileConflictPromptService.confirmBatchUnlink(filesToUnlink);
			if (confirmation === 'cancel') {
				throw new Error('Unlink operation cancelled by user');
			}
		}

		const tx = this.requireDb().transaction(this.FILES_STORE, 'readwrite');
		const store = tx.objectStore(this.FILES_STORE);

		for (const file of filesToUnlink) {
			const updatedFile = {
				...file,
				documentId: undefined,
				lastModified: Date.now(),
			};
			await store.put(updatedFile);
		}

		await tx.done;
		fileStorageEventEmitter.emitChange();
	}

	async deleteFileByPath(
		filePath: string,
		options?: {
			showDeleteDialog?: boolean;
			hardDelete?: boolean;
			allowLinkedFileDelete?: boolean;
		},
	): Promise<void> {
		const file = await this.getFileByPath(filePath, true);
		if (file) {
			await this.deleteFile(file.id, options);
		}
	}

	async getFileByPath(
		path: string,
		includeDeleted = false,
	): Promise<FileNode | undefined> {
		if (!this.db) await this.initialize();
		const index = this.requireDb()
			.transaction(this.FILES_STORE)
			.store.index('path');
		let cursor = await index.openCursor(IDBKeyRange.only(path));

		while (cursor) {
			const file = cursor.value as FileNode;
			if (includeDeleted || !file.isDeleted) {
				return file;
			}
			cursor = await cursor.continue();
		}

		return undefined;
	}

	async getFilesByPath(
		pathPrefix: string,
		includeDeleted = false,
		options?: {
			fileExtension?: string;
			excludeDirectories?: boolean;
		},
	): Promise<FileNode[]> {
		if (!this.db) await this.initialize();

		const tx = this.requireDb().transaction(this.FILES_STORE);
		const index = tx.store.index('path');
		const files: FileNode[] = [];

		let cursor = await index.openCursor();
		while (cursor) {
			const file = cursor.value as FileNode;

			if (
				file.path.startsWith(pathPrefix) &&
				(includeDeleted || !file.isDeleted)
			) {
				if (options?.excludeDirectories && file.type === 'directory') {
					cursor = await cursor.continue();
					continue;
				}

				if (
					options?.fileExtension &&
					!file.path.endsWith(options.fileExtension)
				) {
					cursor = await cursor.continue();
					continue;
				}

				files.push(file);
			}

			cursor = await cursor.continue();
		}

		return files;
	}

	async getChildrenByPath(path: string): Promise<FileNode[]> {
		if (!this.db) await this.initialize();

		const tx = this.requireDb().transaction(this.FILES_STORE);
		const index = tx.store.index('path');
		const files: FileNode[] = [];

		let cursor = await index.openCursor();
		while (cursor) {
			const file = cursor.value as FileNode;
			const filePath = file.path;

			if (
				filePath.startsWith(path) &&
				filePath !== path &&
				!filePath.slice(path.length + 1).includes('/')
			) {
				files.push(file);
			}

			cursor = await cursor.continue();
		}

		return files;
	}

	async getAllFiles(
		includeDeleted = true,
		excludeSyncIgnored = false,
		includeContent = true,
	): Promise<FileNode[]> {
		if (!this.db) await this.initialize();
		const allFiles = await this.requireDb().getAll(this.FILES_STORE);

		let filteredFiles = allFiles;

		if (!includeDeleted) {
			filteredFiles = filteredFiles.filter((file) => !file.isDeleted);
		}

		if (excludeSyncIgnored) {
			filteredFiles = filteredFiles.filter((file) => !file.excludeFromSync);
		}

		if (!includeContent) {
			filteredFiles = filteredFiles.map(
				({ content: _content, ...rest }) => rest as FileNode,
			);
		}

		return filteredFiles;
	}

	getFileContentCache(id: string): string | ArrayBuffer | null | undefined {
		return this.contentCache.get(id);
	}

	async rememberLocalWriteBaseline(
		file: Pick<FileNode, 'id' | 'path'>,
		content: string | ArrayBuffer | null,
	): Promise<void> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const existing = (await db.get(
			this.LOCAL_WRITE_BASELINES_STORE,
			file.id,
		)) as
			| LocalWriteBaselineRecord
			| undefined;
		if (!existing || existing.path !== file.path) {
			await db.put(this.LOCAL_WRITE_BASELINES_STORE, {
				fileId: file.id,
				path: file.path,
				content: content instanceof ArrayBuffer ? content.slice(0) : content,
			});
		}
	}

	async getLocalWriteBaselines(
		projectId: string,
	): Promise<LocalWriteBaselineRecord[]> {
		if (this.projectId !== projectId || !this.db) {
			await this.initialize(`yjs:${projectId}`);
		}
		return (await this.requireDb().getAll(
			this.LOCAL_WRITE_BASELINES_STORE,
		)) as LocalWriteBaselineRecord[];
	}

	async clearLocalWriteBaseline(fileId: string): Promise<void> {
		if (!this.db) return;
		await this.requireDb().delete(this.LOCAL_WRITE_BASELINES_STORE, fileId);
	}

	setFileContentCache(id: string, content: string | ArrayBuffer | null): void {
		this.contentCache.set(id, content instanceof ArrayBuffer ? content.slice(0) : content);
	}

	async updateFileContent(
		id: string,
		content: ArrayBuffer | string,
		options: { preserveTimestamp?: boolean } = {},
	): Promise<FileNode | undefined> {
		if (!this.db) await this.initialize();
		const projectId = this.projectId;
		const db = this.requireDb();
		const assertSaveScope = () => {
			if (this.db !== db || this.projectId !== projectId)
				throw new Error(t('The file was not saved in browser storage'));
		};
		const file = await db.get(this.FILES_STORE, id) as FileNode | undefined;
		assertSaveScope();
		if (!file) return undefined;

		const wasDeleted = Boolean(file.isDeleted);
		const previousContent = file.content;
		const cachedDiskContent = this.contentCache.get(id);
		const expectedDiskContent = wasDeleted
			? null
			: cachedDiskContent === undefined
				? previousContent
				: cachedDiskContent;
		if (
			fileHandlerService.hasWorkspacePermissionPending(projectId) &&
			expectedDiskContent !== undefined
		) {
			await this.rememberLocalWriteBaseline(file, expectedDiskContent);
			assertSaveScope();
		}
		file.content = content;
		file.size =
			typeof content === 'string'
				? new Blob([content]).size
				: content.byteLength;

		if (!options.preserveTimestamp) {
			file.lastModified = Date.now();
		}

		const hasContent =
			(typeof content === 'string' && content.length > 0) ||
			(content instanceof ArrayBuffer && content.byteLength > 0);

		if (hasContent && file.isDeleted) {
			file.isDeleted = false;
		}

		// An overwrite may reuse the old record's space. Storage estimates are
		// rounded and cannot predict whether IndexedDB can commit a replacement.
		// Let the actual write decide; guardWrite reports a real quota failure.
		await this.guardWrite(async () => {
			assertSaveScope();
			await db.put(this.FILES_STORE, file);
		});
		assertSaveScope();
		fileHandlerService.rememberPermissionPendingOriginal(file, expectedDiskContent);
		const report = await fileHandlerService.mirrorFiles(
			[file],
			expectedDiskContent === undefined ? undefined : new Map([[file.id, expectedDiskContent]]),
		);
		assertSaveScope();
		const diskWrite = report.entries[0];
		if (diskWrite?.outcome === 'written' ||
			(diskWrite?.reason === 'not-linked' && !fileHandlerService.hasWorkspacePermissionPending(projectId))) {
			this.setFileContentCache(id, content);
		}
		if (diskWrite?.outcome === 'written') {
			try {
				await this.clearLocalWriteBaseline(id);
			} catch (error) {
				moduleLog.warn('Failed to clear a completed local-write baseline', error);
			}
		}

		fileStorageEventEmitter.emitChange(
			wasDeleted !== Boolean(file.isDeleted)
				? { kind: 'structure' }
				: {
						kind: 'content',
						fileId: file.id,
						filePath: file.path,
						size: file.size,
						lastModified: file.lastModified,
					},
		);
		return file;
	}

	async updateFileContentIfUnchanged(
		id: string,
		expectedContent: string,
		content: string,
	): Promise<ConditionalFileContentUpdate> {
		if (!this.db) await this.initialize();
		const projectId = this.projectId;
		const db = this.requireDb();
		const assertSaveScope = () => {
			if (this.db !== db || this.projectId !== projectId) {
				throw new Error(t('The file was not saved in browser storage'));
			}
		};
		const tx = db.transaction(this.FILES_STORE, 'readwrite');
		const stored = await tx.store.get(id) as FileNode | undefined;
		assertSaveScope();
		if (!stored) {
			await tx.done;
			return { status: 'not-found' };
		}
		let storedText: string | null = null;
		if (typeof stored.content === 'string') {
			storedText = stored.content;
		} else if (stored.content instanceof ArrayBuffer) {
			try {
				storedText = new TextDecoder('utf-8', { fatal: true }).decode(stored.content);
			} catch {
				storedText = null;
			}
		}
		if (stored.isDeleted || storedText !== expectedContent) {
			await tx.done;
			return { status: 'conflict' };
		}

		const cachedDiskContent = this.contentCache.get(id);
		const expectedDiskContent: string | ArrayBuffer | null = cachedDiskContent === undefined
			? (stored.content ?? null)
			: cachedDiskContent;
		const file: FileNode = {
			...stored,
			content,
			size: new Blob([content]).size,
			lastModified: Date.now(),
		};
		await this.guardWrite(async () => {
			assertSaveScope();
			await tx.store.put(file);
			await tx.done;
		});
		assertSaveScope();

		if (fileHandlerService.hasWorkspacePermissionPending(projectId)) {
			await this.rememberLocalWriteBaseline(file, expectedDiskContent);
			assertSaveScope();
		}
		fileHandlerService.rememberPermissionPendingOriginal(file, expectedDiskContent);
		const report = await fileHandlerService.mirrorFiles(
			[file],
			new Map([[file.id, expectedDiskContent]]),
		);
		assertSaveScope();
		const diskWrite = report.entries[0];
		if (
			diskWrite?.outcome === 'written' ||
			(diskWrite?.reason === 'not-linked' &&
				!fileHandlerService.hasWorkspacePermissionPending(projectId))
		) {
			this.setFileContentCache(id, content);
		}
		if (diskWrite?.outcome === 'written') {
			try {
				await this.clearLocalWriteBaseline(id);
			} catch (error) {
				moduleLog.warn('Failed to clear a completed local-write baseline', error);
			}
		}
		fileStorageEventEmitter.emitChange({
			kind: 'content',
			fileId: file.id,
			filePath: file.path,
			size: file.size,
			lastModified: file.lastModified,
		});
		return { status: 'updated', file };
	}

	private textContent(file: FileNode): string | null {
		if (typeof file.content === 'string') return file.content;
		if (!(file.content instanceof ArrayBuffer)) return null;
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(file.content);
		} catch {
			return null;
		}
	}

	async createTextFileIfAbsent(file: FileNode): Promise<ConditionalFileCreate> {
		if (file.type !== 'file' || this.textContent(file) === null) {
			throw new Error(t('Only UTF-8 text files can be created conditionally'));
		}
		return this.createFileIfAbsent(file);
	}

	/** Preserve an existing project asset, including binary images, on collision. */
	async createFileIfAbsent(file: FileNode): Promise<ConditionalFileCreate> {
		const requestedProjectId = this.projectId;
		if (!this.db) await this.initialize();
		const requestedDb = this.requireDb();
		if (file.type !== 'file' || (typeof file.content !== 'string' && !(file.content instanceof ArrayBuffer)))
			throw new Error(t('The file was not saved in browser storage'));
		await quotaService.ensureSpace(this.getContentSize(file));
		if (this.projectId !== requestedProjectId || this.db !== requestedDb)
			throw new Error(t('Workspace changed'));
		const db = this.requireDb();
		const projectId = this.projectId;
		const created = await this.guardWrite(async () => {
			if (this.projectId !== projectId || this.db !== db)
				throw new Error(t('Workspace changed'));
			const tx = db.transaction(this.FILES_STORE, 'readwrite');
			const store = tx.store;
			const index = store.index('path');
			try {
				const parts = file.path.split('/').filter(Boolean);
				const parentPaths = parts.slice(0, -1).map((_, index) => `/${parts.slice(0, index + 1).join('/')}`);
				// Queue all IndexedDB reads together. No unrelated async operation may
				// let this read/write transaction finish before its conditional writes.
				const [entriesByPath, occupiedId] = await Promise.all([
					Promise.all([...parentPaths, file.path].map(path => index.getAll(path) as Promise<FileNode[]>)),
					store.get(file.id),
				]);
				const targetEntries = entriesByPath[parentPaths.length];
				if (this.projectId !== projectId || this.db !== db)
					throw new Error(t('Workspace changed'));
				if ((occupiedId && occupiedId.path !== file.path) || targetEntries.some(entry => !entry.isDeleted) ||
					entriesByPath.slice(0, -1).some(entries => {
						const active = entries.filter(entry => !entry.isDeleted);
						return active.length > 1 || active.some(entry => entry.type !== 'directory');
					})) {
					await tx.done;
					return null;
				}
				const writes: Promise<unknown>[] = [];
				parentPaths.forEach((path, index) => {
					const entries = entriesByPath[index];
					if (entries.some(entry => !entry.isDeleted)) return;
					const deletedDirectory = entries.find(entry => entry.type === 'directory');
					writes.push(store.put({
						...(deletedDirectory ?? {}), id: deletedDirectory?.id ?? nanoid(),
						name: parts[index], path, type: 'directory', lastModified: Date.now(),
						size: 0, isDeleted: false, content: undefined,
					}));
				});
				const deleted = targetEntries.find(entry => entry.type === 'file');
				const next: FileNode = {
					...file, id: deleted?.id ?? file.id, isDeleted: false,
					createdAt: deleted?.createdAt ?? file.createdAt ?? file.lastModified,
				};
				writes.push(store.put(next));
				await Promise.all(writes);
				await tx.done;
				this.assertDeletionScope(db, projectId);
				return next;
			} catch (error) {
				try { tx.abort(); } catch { /* Transaction may already be settled. */ }
				throw error;
			}
		});
		if (!created) return { status: 'conflict' };
		await fileHandlerService.mirrorFiles([created]);
		this.assertDeletionScope(db, projectId);
		fileStorageEventEmitter.emitChange({ kind: 'structure' });
		return { status: 'created', file: created };
	}

	async moveTextFileIfUnchanged(
		id: string,
		expectedPath: string,
		expectedContent: string,
		targetPath: string,
	): Promise<ConditionalFileStructureUpdate> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const projectId = this.projectId;
		let previous: FileNode | undefined;
		const moved = await this.guardWrite(async () => {
			const tx = db.transaction(this.FILES_STORE, 'readwrite');
			const store = tx.store;
			const index = store.index('path');
			try {
				const source = await store.get(id) as FileNode | undefined;
				this.assertDeletionScope(db, projectId);
				if (!source || source.isDeleted) {
					await tx.done;
					return { status: 'not-found' } as const;
				}
				if (
					source.type !== 'file' ||
					source.path !== expectedPath ||
					this.textContent(source) !== expectedContent
				) {
					await tx.done;
					return { status: 'conflict' } as const;
				}
				const targetEntries = await index.getAll(targetPath) as FileNode[];
				if (targetEntries.some((entry) => !entry.isDeleted && entry.id !== id)) {
					await tx.done;
					return { status: 'conflict' } as const;
				}
				const parts = targetPath.split('/').filter(Boolean);
				let parentPath = '';
				for (const part of parts.slice(0, -1)) {
					parentPath += `/${part}`;
					const entries = await index.getAll(parentPath) as FileNode[];
					const active = entries.filter((entry) => !entry.isDeleted);
					if (active.length > 1 || active.some((entry) => entry.type !== 'directory')) {
						await tx.done;
						return { status: 'conflict' } as const;
					}
					if (active.length === 0) {
						const deletedDirectory = entries.find((entry) => entry.type === 'directory');
						await store.put({
							...(deletedDirectory ?? {}),
							id: deletedDirectory?.id ?? nanoid(),
							name: part,
							path: parentPath,
							type: 'directory',
							lastModified: Date.now(),
							size: 0,
							isDeleted: false,
							content: undefined,
						});
					}
				}
				previous = { ...source };
				const next: FileNode = {
					...source,
					name: targetPath.split('/').at(-1) ?? source.name,
					path: targetPath,
					mimeType: getMimeType(targetPath),
					lastModified: Date.now(),
				};
				await store.put(next);
				await tx.done;
				this.assertDeletionScope(db, projectId);
				return { status: 'updated', file: next } as const;
			} catch (error) {
				try { tx.abort(); } catch { /* Transaction may already be settled. */ }
				throw error;
			}
		});
		if (moved.status !== 'updated' || !previous) return moved;
		await fileHandlerService.mirrorFiles([moved.file]);
		await fileHandlerService.removeFromDisk([previous]);
		this.assertDeletionScope(db, projectId);
		fileStorageEventEmitter.emitChange({ kind: 'structure' });
		return moved;
	}

	async deleteTextFileIfUnchanged(
		id: string,
		expectedPath: string,
		expectedContent: string,
	): Promise<ConditionalFileStructureUpdate> {
		return this.deleteFileIfUnchanged(id, expectedPath, file => this.textContent(file) === expectedContent);
	}

	/** Recheck a newly imported asset and its possible consumers in one write transaction. */
	async deleteAssetIfUnchanged(
		id: string, expectedPath: string, expectedContent: ArrayBuffer,
		unused: (file?: FileNode) => boolean,
	): Promise<ConditionalFileStructureUpdate> {
		const expected = new Uint8Array(expectedContent.slice(0));
		return this.deleteFileIfUnchanged(id, expectedPath, file => {
			// IndexedDB values can come from another realm. Check the binary type
			// without depending on this window's ArrayBuffer constructor.
			if (!file.isBinary || !file.content || typeof file.content === 'string' ||
				Object.prototype.toString.call(file.content) !== '[object ArrayBuffer]' ||
				file.content.byteLength !== expected.byteLength) return false;
			const actual = new Uint8Array(file.content);
			return actual.every((byte, i) => byte === expected[i]);
		}, unused);
	}

	private async deleteFileIfUnchanged(
		id: string, expectedPath: string, matches: (file: FileNode) => boolean,
		unused?: (file?: FileNode) => boolean,
	): Promise<ConditionalFileStructureUpdate> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const projectId = this.projectId;
		let previous: FileNode | undefined;
		const deleted = await this.guardWrite(async () => {
			const tx = db.transaction(this.FILES_STORE, 'readwrite');
			try {
				const source = await tx.store.get(id) as FileNode | undefined;
				this.assertDeletionScope(db, projectId);
				if (!source || source.isDeleted) {
					await tx.done;
					return { status: 'not-found' } as const;
				}
				if (
					source.type !== 'file' ||
					source.path !== expectedPath ||
					!matches(source)
				) {
					await tx.done;
					return { status: 'conflict' } as const;
				}
				if (unused) {
					let cursor = await tx.store.openCursor();
					let count = 0;
					while (cursor) {
						const candidate = cursor.value as FileNode;
						if (++count > 2048 || (candidate.id !== id && !candidate.isDeleted && candidate.type === 'file' && !unused(candidate))) {
							await tx.done;
							return { status: 'conflict' } as const;
						}
						cursor = await cursor.continue();
					}
					this.assertDeletionScope(db, projectId);
					if (!unused()) {
						await tx.done;
						return { status: 'conflict' } as const;
					}
				}
				previous = { ...source };
				const next: FileNode = {
					...source,
					isDeleted: true,
					lastModified: Date.now(),
				};
				await tx.store.put(next);
				await tx.done;
				this.assertDeletionScope(db, projectId);
				return { status: 'updated', file: next } as const;
			} catch (error) {
				try { tx.abort(); } catch { /* Transaction may already be settled. */ }
				throw error;
			}
		});
		if (deleted.status !== 'updated' || !previous) return deleted;
		try {
			await fileHandlerService.removeFromDisk([previous]);
			this.assertDeletionScope(db, projectId);
		} catch (error) {
			const tx = db.transaction(this.FILES_STORE, 'readwrite');
			const current = await tx.store.get(id) as FileNode | undefined;
			if (current?.isDeleted && current.path === expectedPath) {
				await tx.store.put(previous);
			}
			await tx.done;
			fileStorageEventEmitter.emitChange({ kind: 'structure' });
			throw error;
		}
		fileStorageEventEmitter.emitChange({ kind: 'structure' });
		return deleted;
	}

	async restoreTextFileIfDeleted(
		id: string,
		expectedPath: string,
		expectedContent: string,
	): Promise<ConditionalFileStructureUpdate> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const projectId = this.projectId;
		const restored = await this.guardWrite(async () => {
			const tx = db.transaction(this.FILES_STORE, 'readwrite');
			try {
				const source = await tx.store.get(id) as FileNode | undefined;
				if (!source) {
					await tx.done;
					return { status: 'not-found' } as const;
				}
				if (
					!source.isDeleted ||
					source.path !== expectedPath ||
					this.textContent(source) !== expectedContent
				) {
					await tx.done;
					return { status: 'conflict' } as const;
				}
				const next = { ...source, isDeleted: false, lastModified: Date.now() };
				await tx.store.put(next);
				await tx.done;
				this.assertDeletionScope(db, projectId);
				return { status: 'updated', file: next } as const;
			} catch (error) {
				try { tx.abort(); } catch { /* Transaction may already be settled. */ }
				throw error;
			}
		});
		if (restored.status !== 'updated') return restored;
		await fileHandlerService.mirrorFiles([restored.file]);
		this.assertDeletionScope(db, projectId);
		fileStorageEventEmitter.emitChange({ kind: 'structure' });
		return restored;
	}

	private async createUniqueFile(file: FileNode): Promise<FileNode> {
		const baseName = file.name.replace(/\.[^/.]+$/, '');
		const extension = file.name.includes('.')
			? `.${file.name.split('.').pop()}`
			: '';
		let counter = 1;
		let newName = `${baseName} (${counter})${extension}`;
		let newPath = file.path.replace(file.name, newName);

		while (await this.getFileByPath(newPath)) {
			counter++;
			newName = `${baseName} (${counter})${extension}`;
			newPath = file.path.replace(file.name, newName);
		}

		return {
			...file,
			name: newName,
			path: newPath,
			createdAt: file.lastModified,
			launchHandle: undefined,
		};
	}

	async deleteFile(
		id: string,
		options?: {
			showDeleteDialog?: boolean;
			hardDelete?: boolean;
			allowLinkedFileDelete?: boolean;
		},
	): Promise<void> {
		if (!this.db) await this.initialize();
		const db = this.requireDb();
		const projectId = this.projectId;

		const showDialog = options?.showDeleteDialog ?? true;
		const hardDelete = options?.hardDelete ?? false;
		const allowLinkedFileDelete = options?.allowLinkedFileDelete ?? false;

		const file = await this.getFile(id);
		this.assertDeletionScope(db, projectId);
		if (!file) return;

		if (file.documentId && !allowLinkedFileDelete) {
			await this.validateLinkedFileOperation(file, 'delete');
		}

		if (showDialog && !file.documentId) {
			const confirmation = await fileConflictPromptService.confirmDelete(file);
			if (confirmation === 'cancel') {
				throw new Error(t('Delete operation cancelled by user'));
			}
		}

		this.assertDeletionScope(db, projectId);
		await fileHandlerService.removeFromDisk([file]);
		this.assertDeletionScope(db, projectId);

		if (hardDelete) {
			await db.delete(this.FILES_STORE, id);
		} else {
			file.isDeleted = true;
			file.content = undefined;
			if (!allowLinkedFileDelete) {
				// TODO (fabawi): Disable auto unlinking for now
				// file.documentId = undefined;
			}
			file.lastModified = Date.now();
			file.size = 0;
			await db.put(this.FILES_STORE, file);
		}
		fileStorageEventEmitter.emitChange();
	}

	async createDirectoryPath(filePath: string): Promise<void> {
		const pathParts = filePath.split('/').filter((part) => part.length > 0);
		pathParts.pop();

		let currentPath = '';

		for (const part of pathParts) {
			currentPath += `/${part}`;

			const existingDir = await this.getFileByPath(currentPath);
			if (!existingDir) {
				const dirFile: FileNode = {
					id: nanoid(),
					name: part,
					path: currentPath,
					type: 'directory',
					lastModified: Date.now(),
					size: 0,
					isDeleted: false,
				};

				await this.storeFile(dirFile, { showConflictDialog: false });
				moduleLog.info(`Created directory: ${currentPath}`);
			} else if (existingDir.isDeleted) {
				existingDir.isDeleted = false;
				existingDir.lastModified = Date.now();
				await this.storeFile(existingDir, { showConflictDialog: false });
				moduleLog.info(`Restored directory: ${currentPath}`);
			}
		}
	}

	async buildFileTree(): Promise<FileNode[]> {
		const allFiles = await this.getAllFiles(true, false, false);
		const files = allFiles.filter((file) => !file.isDeleted);

		const tree: FileNode[] = [];
		const pathMap: Record<string, FileNode> = {};

		files.forEach((file) => {
			const node: FileNode = {
				id: file.id,
				name: file.name,
				path: file.path,
				type: file.type,
				documentId: file.documentId,
				createdAt: file.createdAt,
				lastModified: file.lastModified,
				size: file.size,
				isBinary: file.isBinary,
				mimeType: file.mimeType,
				launchHandle: file.launchHandle,
				children: file.type === 'directory' ? [] : undefined,
			};

			pathMap[file.path] = node;
		});

		// Older workspaces may already contain several IDs for one directory.
		// Attach each path once without deleting or migrating stored records.
		Object.values(pathMap).forEach((node) => {
			if (node.path === '/') {
				tree.push(node);
				return;
			}

			const lastSlashIndex = node.path.lastIndexOf('/');
			const parentPath =
				lastSlashIndex === 0 ? '/' : node.path.substring(0, lastSlashIndex);

			const parentNode = pathMap[parentPath];
			if (parentNode?.children) {
				parentNode.children.push(node);
			} else {
				tree.push(node);
			}
		});

		return tree;
	}

	cleanup(): void {
		if (this.db) {
			this.db.close();
			this.db = null;
		}
		this.contentCache.clear();
		this.projectId = '';
		moduleLog.info('Cleaned up connection');
	}

	async switchToProject(docUrl: string): Promise<void> {
		const hash = docUrl.split(':').pop() || '';
		const newProjectId = hash;

		if (this.projectId !== newProjectId) {
			moduleLog.info(
				`Switching from project ${this.projectId} to ${newProjectId}`,
			);
			await this.cleanup();
			await this.initialize(docUrl);
		}
	}

	isConnectedToProject(projectId: string): boolean {
		return this.projectId === projectId && this.db !== null;
	}
}

export const fileStoreService = new FileStoreService();
