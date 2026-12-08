// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import Modal from '@/components/common/Modal';
import { UploadIcon } from '@/components/common/Icons';
import { useAuth } from '@/hooks/useAuth';
import { useSecrets } from '@/hooks/useSecrets';
import { editorDraftService } from '@/services/EditorDraftService';
import { saveProjectEditorDrafts } from '@/services/EditorFileSaveService';
import { fileStoreService } from '@/services/FileStoreService';
import { gitService } from '@/services/GitService';
import { gitSyncService } from '@/services/GitSyncService';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';
import type { RinspaceManagedWorkspaceRuntime } from './RinspaceManagedWorkspace';
import { catalogProject, type ProjectWire } from './RinspaceProjectCatalog';
import { loadRinspaceSession } from './RinspaceSession';
import RinspaceProjectEdit from './RinspaceProjectEdit';
import type { ProjectManagementResult } from './RinspaceProjectCreation';
import { changeMarkdownBook, readMarkdownBook } from '../../viewers/milkdown/MarkdownBookFiles';
import type { ProjectManagementIntent } from './RinspaceProjectCreation';
import { rinspaceAuthoringActivity } from './RinspaceAuthoringActivity';
import RinspaceLegacyDraftRecovery from './RinspaceLegacyDraftRecovery';

interface Props { projectId?: string; runtime: RinspaceManagedWorkspaceRuntime }

export default function RinspacePublishToolbar({ projectId, runtime }: Props) {
	const { user } = useAuth();
	const secrets = useSecrets();
	const [projection, setProjection] = useState<{ project: WorkspaceCatalogProject; projectId: string; epoch: number; context: ReturnType<RinspaceManagedWorkspaceRuntime['getCurrentContext']> } | null>(null);
	const [open, setOpen] = useState(false);
	const [notice, setNotice] = useState('');
	const [pending, setPending] = useState<ProjectManagementResult | null>(null);
	const [epoch, setEpoch] = useState(0);
	const project = projection?.projectId === projectId && projection?.epoch === epoch &&
		projection.context === runtime.getCurrentContext() ? projection.project : null;
	const [busy, setBusy] = useState(false);
	const releaseActivity = useRef<(() => void) | undefined>(undefined);
	const release = () => { releaseActivity.current?.(); releaseActivity.current = undefined; };
	useEffect(() => () => releaseActivity.current?.(), [projectId]);
	useEffect(() => runtime.onContextInvalidated(() => {
		setOpen(false); setProjection(null); setPending(null); setEpoch(value => value + 1);
	}), [runtime]);
	useEffect(() => {
		const context = runtime.getCurrentContext();
		if (!projectId || !context || context.binding.workspaceId !== projectId) return;
		const controller = new AbortController();
		void (async () => {
			const session = await loadRinspaceSession(globalThis.fetch, controller.signal);
			if (session.user.id !== context.identity.actorId) return;
			const coordinate = context.binding.repositoryFullName;
			if (!coordinate) return;
			const ref = context.binding.ref.replace(/^refs\/heads\//, '');
			const response = await fetch(`/rinspace/api/editor/v1/projects/${coordinate.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, {
				credentials: 'include', cache: 'no-store', signal: controller.signal,
			});
			if (!response.ok) return;
			const value = await response.json() as { project: ProjectWire; ref: string };
			const item = catalogProject(value.project);
			if (item?.management && item.id === context.binding.repositoryId && value.ref === ref && !controller.signal.aborted)
				setProjection({ project: item, projectId, epoch, context });
		})().catch(() => { /* Missing management never elevates repository ACL. */ });
		return () => controller.abort();
	}, [projectId, runtime, epoch]);

	const assertCurrent = () => {
		const context = runtime.getCurrentContext();
		if (!projectId || !project || !context || context.binding.workspaceId !== projectId ||
			context.binding.repositoryId !== project.id || fileStoreService.getCurrentProjectId() !== projectId)
			throw new Error(t('Rinspace account changed. Reopen project management for the current account.'));
		return context;
	};
	const prepareSource = async (input: ProjectManagementIntent) => {
		assertCurrent();
		setNotice('');
		releaseActivity.current = rinspaceAuthoringActivity.acquire(projectId!);
		await saveProjectEditorDrafts(projectId!);
		if (project?.contentType === 'book' && project.management?.sourceFormat === 'markdown') {
			const snapshot = await readMarkdownBook();
			if (snapshot.catalog.title !== input.title)
				await changeMarkdownBook(projectId!, value => ({ ...value, title: input.title }));
		}
		assertCurrent();
		if ((await gitService.getChanges(projectId!)).length)
			await gitService.commit(projectId!, 'Update manuscript', user);
		if (editorDraftService.listDirty(projectId!).length)
			throw new Error(t('The document changed while saving. Save the latest changes before publishing.'));
		const result = await gitSyncService.push(projectId!, secrets);
		assertCurrent();
		return { sourceCommit: result.canonicalOid };
	};
	const accept = async (result: ProjectManagementResult) => {
		// A synchronous draft/metadata save has nothing to poll. Retaining that
		// receipt here hides the form forever, including after reopening the modal.
		setPending(result.publicationPending ? result : null);
		try {
			assertCurrent();
			if (editorDraftService.listDirty(projectId!).length || (await gitService.getChanges(projectId!)).length)
				throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
			const fetched = await gitSyncService.fetchForMerge(projectId!, secrets);
			if (!fetched) throw new Error(t('The remote version is unavailable'));
			try {
				if (result.pendingCommit && fetched.remoteOid !== result.pendingCommit)
					throw new Error(t('The remote version changed. Pull it from Git history.'));
				const merged = await gitService.mergeBranch(projectId!, fetched.temporaryBranch, user);
				if (merged.status !== 'merged')
					throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
				if (editorDraftService.listDirty(projectId!).length)
					throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
				// mergeBranch already checks out the merged tree. A reset here could
				// erase a file written by Lin while the network request was pending.
				await gitSyncService.markFetchedSynced(projectId!, fetched);
			} finally { await gitSyncService.discardFetched(projectId!, fetched.temporaryBranch); }
			setNotice(result.publicationPending ? t('Publication is being processed.') : t('Project information saved.'));
		} catch (cause) { setNotice(cause instanceof Error ? cause.message : t('Project update unavailable')); }
		release();
		setBusy(false);
		setOpen(true);
		setEpoch(value => value + 1);
	};
	useEffect(() => {
		if (!pending?.publicationPending || !pending.pendingCommit || !project?.management) return;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		const poll = async () => {
			try {
				const context = runtime.getCurrentContext();
				const session = await loadRinspaceSession(globalThis.fetch, controller.signal);
				if (controller.signal.aborted || context !== runtime.getCurrentContext() ||
					session.user.id !== context?.identity.actorId) return;
				const response = await fetch(`/api/content/${encodeURIComponent(project.management!.slug)}/publication-progress`, { credentials: 'include', cache: 'no-store', signal: controller.signal });
				// The progress API returns 204 after a publication has settled. The
				// author may reach this poll after the last progress event disappeared.
				// Only the exact active HTML/PDF pair can confirm that case.
				let verifyActivation = response.ok && response.status === 204;
				if (response.ok && response.status !== 204) {
					const value = await response.json() as { state: string; author?: {sourceCommit?: string}; failure?: {message: string} };
					if (value.author?.sourceCommit === pending.pendingCommit) {
						verifyActivation = value.state === 'published';
						if (value.state === 'failed' || value.state === 'superseded') { setNotice(value.failure?.message || t('Publication failed')); setPending(null); return; }
					}
				}
				if (verifyActivation) {
					const options = { credentials: 'include' as const, cache: 'no-store' as const, signal: controller.signal };
					const kind = project.contentType === 'book' ? 'book' : 'article';
					const [content, pdf] = await Promise.all([
						fetch(`/api/content/${encodeURIComponent(project.management!.slug)}`, options),
						pending.publicationStatus === 'draft' ? Promise.resolve(null) : fetch(`/api/publications/${kind}/${project.management!.contentId}/pdf`, options),
					]);
					if (content.ok && (!pdf || pdf.ok)) {
						const detail = await content.json() as { publicationCommit?: string; publicationPending?: boolean };
						const edition = pdf ? await pdf.json() as {sourceRevision?: string; sha256: string} : null;
						if (!controller.signal.aborted && detail.publicationCommit === pending.pendingCommit && !detail.publicationPending &&
							(!edition || edition.sourceRevision === `git:${pending.pendingCommit}` && /^[0-9a-f]{64}$/.test(edition.sha256))) {
							setNotice(pending.publicationStatus === 'draft' ? t('Draft saved') : t('Published'));
							setEpoch(value => value + 1);
							setPending(null); return;
						}
					}
				}
			} catch { /* A temporary connection failure preserves the pending result. */ }
			if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 3000);
		};
		void poll();
		return () => { controller.abort(); clearTimeout(timer); };
	}, [pending, project, runtime]);
	if (!project?.management) return null;
	return <>
		{projectId && runtime.getCurrentContext()?.identity.actorId && <RinspaceLegacyDraftRecovery key={`${projectId}:${runtime.getCurrentContext()!.identity.actorId}`}
			actorId={runtime.getCurrentContext()!.identity.actorId} projectId={projectId} project={project} />}
		<button type='button' className='ui-icon-button' data-variant='subtle' data-size='sm'
			title={notice || t('Publish')} aria-label={t('Publish')}
			onClick={() => setOpen(true)}><UploadIcon /></button>
		<Modal isOpen={open} onClose={() => { if (!busy) setOpen(false); }} title={t('Publish')} size='large' closeOnClickOutside={false}>
			{notice && <p className='ui-message' role='status'>{notice}</p>}
			{!pending && <RinspaceProjectEdit project={project} onClose={() => setOpen(false)}
				onSaved={accept} beforeSave={prepareSource} publishSource onBusyChange={value => { setBusy(value); if (!value) release(); }} />}
		</Modal>
	</>;
}
