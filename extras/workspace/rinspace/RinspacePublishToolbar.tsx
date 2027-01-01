// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import Modal from '@/components/common/Modal';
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
import { loadRinspaceSession, type RinspaceNativeSession } from './RinspaceSession';
import { isTemplateBookTitleChange, publicationRead, publicationIsActive, publicationMatchesIntent, publishManagedProject, PublicationUnconfirmedError, type PublicationProgress } from './RinspacePublication';
import RinspaceProjectEdit from './RinspaceProjectEdit';
import RinspacePublicationMeta from './RinspacePublicationMeta';
import type { ProjectManagementResult } from './RinspaceProjectCreation';
import type { ProjectManagementIntent } from './RinspaceProjectCreation';
import RinspaceWritingFocus from './RinspaceWritingFocus';
import { connectAppWriter } from './RinspaceAppWriter';
import { rinspaceAuthoringActivity } from './RinspaceAuthoringActivity';
import RinspaceLegacyDraftRecovery from './RinspaceLegacyDraftRecovery';

interface Props { projectId?: string; runtime: RinspaceManagedWorkspaceRuntime }

export default function RinspacePublishToolbar(props: Props) {
	return <RinspacePublishControls key={props.projectId} {...props} />;
}

function RinspacePublishControls({ projectId, runtime }: Props) {
	const { user } = useAuth();
	const secrets = useSecrets();
	const [projection, setProjection] = useState<{ project: WorkspaceCatalogProject; projectId: string; epoch: number; remoteHead?: string; context: ReturnType<RinspaceManagedWorkspaceRuntime['getCurrentContext']> } | null>(null);
	const [open, setOpen] = useState(false);
	const [notice, setNotice] = useState('');
	const [pending, setPending] = useState<ProjectManagementResult | null>(null);
	const [phase, setPhase] = useState('');
	const [unconfirmed, setUnconfirmed] = useState<ProjectManagementIntent | null>(null);
	const [checking, setChecking] = useState(false);
	const [pollUnavailable, setPollUnavailable] = useState(false);
	const [pollVersion, setPollVersion] = useState(0);
	const acceptedForm = useRef<WorkspaceCatalogProject | null>(null);
	const preparedSession = useRef<RinspaceNativeSession | null>(null);
	const contextAbort = useRef(new AbortController());
	const [epoch, setEpoch] = useState(0);
	const project = projection && projection.projectId === projectId &&
		projection.context === runtime.getCurrentContext() ? projection.project : null;
	const [busy, setBusy] = useState(false);
	const [synchronizing, setSynchronizing] = useState(false);
	const accepting = useRef(false);
	const appWriter = useRef<ReturnType<typeof connectAppWriter>>(undefined);
	const appBusy = useRef(false);
	const [inApp, setInApp] = useState(false);
	useEffect(() => { appBusy.current = busy || synchronizing || checking; }, [busy, synchronizing, checking]);
	useEffect(() => {
		const context = runtime.getCurrentContext();
		if (!context || !project || !projectId || context.binding.workspaceId !== projectId) return;
		const connection = connectAppWriter({
			project, projectId, actor: context.identity.actorId, user, secrets, remoteHead: projection?.remoteHead,
			active: () => runtime.getCurrentContext() === context && !contextAbort.current.signal.aborted,
			busy: () => appBusy.current || accepting.current,
		});
		appWriter.current = connection;
		setInApp(Boolean(connection));
		return () => { connection?.dispose(); appWriter.current = undefined; };
	}, [runtime, project, projectId, user, secrets, projection?.remoteHead]);
	const releaseActivity = useRef<(() => void) | undefined>(undefined);
	const release = () => { releaseActivity.current?.(); releaseActivity.current = undefined; };
	// The keyed controls own one project's state and cancel its work on exit.
	useEffect(() => {
		// Strict Mode replays effect setup/cleanup without discarding refs.
		contextAbort.current = new AbortController();
		return () => { contextAbort.current.abort(); releaseActivity.current?.(); releaseActivity.current = undefined; };
	}, []);
	useEffect(() => runtime.onContextInvalidated(() => {
		appWriter.current?.invalid();
		contextAbort.current.abort(); contextAbort.current = new AbortController();
		release();
		setOpen(false); setProjection(null); setPending(null); setUnconfirmed(null); setChecking(false); setBusy(false); setNotice(''); setPhase(''); preparedSession.current = null; acceptedForm.current = null; accepting.current = false; setSynchronizing(false); setEpoch(value => value + 1);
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
			const value = await response.json() as { project: ProjectWire; ref: string; remoteHead?: string };
			const item = catalogProject(value.project);
			if (item?.management && item.id === context.binding.repositoryId && value.ref === ref && !controller.signal.aborted) {
				// An accepted save can precede Main's metadata projection. Keep the
				// submitted settings so reopening cannot silently submit older values.
				const saved = acceptedForm.current;
				if (saved?.management && !publicationMatchesIntent(item, {
					title: saved.management.untitled ? '' : saved.name, excerpt: saved.management.excerpt, coverRef: saved.management.coverUrl,
					sourceVisibility: saved.management.sourceVisibility, publicationStatus: saved.management.publicationStatus,
					tagIds: saved.management.tags.map(tag => tag.id),
				})) return;
				acceptedForm.current = null;
				setProjection({ project: item, projectId, epoch, context, remoteHead: value.remoteHead });
			}
		})().catch(() => { /* Missing management never elevates repository ACL. */ });
		return () => controller.abort();
	}, [projectId, runtime, epoch]);

	const assertCurrent = () => {
		const context = runtime.getCurrentContext();
		if (!projectId || !project || !context || context.binding.workspaceId !== projectId ||
			context !== projection?.context || context.binding.repositoryId !== project.id || fileStoreService.getCurrentProjectId() !== projectId)
			throw new Error(t('Rinspace account changed. Reopen project management for the current account.'));
		return context;
	};
	const prepareSource = async (_input: ProjectManagementIntent, requestSignal?: AbortSignal) => {
		const context = assertCurrent();
		if (accepting.current) throw new Error(t('Updating local copy...'));
		const signal = requestSignal ? AbortSignal.any([requestSignal, contextAbort.current.signal]) : contextAbort.current.signal;
		setNotice('');
		setPhase(t('Saving manuscript...'));
		const session = await loadRinspaceSession(globalThis.fetch, signal);
		signal.throwIfAborted(); assertCurrent();
		if (session.user.id !== context.identity.actorId) throw new Error(t('Rinspace account changed. Reopen project management for the current account.'));
		preparedSession.current = session;
		releaseActivity.current = rinspaceAuthoringActivity.acquire(projectId!);
		await saveProjectEditorDrafts(projectId!);
		signal.throwIfAborted(); assertCurrent();
		const changes = await gitService.getChanges(projectId!);
		if (changes.some(change => change.path.replace(/^\//, '') === 'rinspace.yaml'))
			throw new Error(t('Save and push your rinspace.yaml changes in Git before editing publication settings.'));
		// An already committed manifest never appears in getChanges(). Compare
		// this one file with the exact revision used to populate the form.
		const projected = project?.management?.manifestCommit;
		if (projected) {
			const head = await gitService.getHeadOid(projectId!);
			if (!head || (head !== projected && await gitService.compareFile(projectId!, 'rinspace.yaml',
				{ kind: 'commit', oid: projected }, { kind: 'commit', oid: head }))) {
				throw new Error(t('Publication settings changed in Git. Sync the repository and reopen the project before saving.'));
			}
		}
		signal.throwIfAborted(); assertCurrent();
		if (changes.length)
			await gitService.commit(projectId!, 'Update manuscript', user);
		if (editorDraftService.listDirty(projectId!).length)
			throw new Error(t('The document changed while saving. Save the latest changes before publishing.'));
		setPhase(t('Uploading manuscript...'));
		signal.throwIfAborted(); assertCurrent();
		const result = await gitSyncService.push(projectId!, secrets);
		assertCurrent();
		setPhase(t('Submitting publication...'));
		return { sourceCommit: result.canonicalOid };
	};
	const savePublication = async (input: ProjectManagementIntent, signal: AbortSignal, inspectOnly = false) => {
		const context = assertCurrent();
		signal = AbortSignal.any([signal, contextAbort.current.signal]);
		if (!project || !preparedSession.current) throw new Error(t('Project update unavailable'));
		try { return await publishManagedProject({ project, input, signal, session: preparedSession.current, assertCurrent, inspectOnly,
			onReconcile: () => { if (context === runtime.getCurrentContext()) setPhase(t('Checking publication...')); },
			onReconciled: value => setProjection({ project: value, projectId: projectId!, epoch, context }),
			confirmSource: async (commit, recoverySignal) => {
				assertCurrent(); recoverySignal.throwIfAborted();
				const fetched = await gitSyncService.fetchForMerge(projectId!, secrets, recoverySignal);
				if (!fetched) return false;
				try {
					assertCurrent();
					if (fetched.remoteOid !== commit || !input.sourceCommit) return false;
					const comparison = await gitService.compare(projectId!, input.sourceCommit, commit);
					return comparison.files.every(file => file.path === 'rinspace.yaml' ||
						(project.contentType === 'book' && project.management?.sourceFormat === 'latex' &&
							file.path === 'main.tex' && file.type === 'modified' &&
							isTemplateBookTitleChange(file.leftContent, file.rightContent, project.name, input.title)));
				} finally { await gitSyncService.discardFetched(projectId!, fetched.temporaryBranch); }
			},
		}); } catch (cause) {
			if (cause instanceof PublicationUnconfirmedError && runtime.getCurrentContext() === context) {
				setUnconfirmed(input); setNotice(t(cause.message)); setBusy(false); release();
			}
			throw cause;
		}
	};
	const accept = async (result: ProjectManagementResult, savedProject?: WorkspaceCatalogProject) => {
		const context = assertCurrent();
		if (result.repositoryId !== project!.id) throw new Error(t('Project update unavailable'));
		if (savedProject && savedProject.id === project!.id && savedProject.management?.contentId === project!.management?.contentId) {
			acceptedForm.current = savedProject;
			setProjection({ project: savedProject, projectId: projectId!, epoch, context });
		}
		accepting.current = true; setSynchronizing(true);
		const operationRelease = releaseActivity.current;
		const signal = contextAbort.current.signal;
		// A synchronous draft/metadata save has nothing to poll. Retaining that
		// receipt here hides the form forever, including after reopening the modal.
		setPending(result.publicationPending ? result : null);
		if (appWriter.current && !result.publicationPending && result.pendingCommit && result.publicationStatus === 'published') {
			void publicationIsActive(project!, result.pendingCommit, 'published', signal)
				.then(active => { if (active && !signal.aborted && context === runtime.getCurrentContext()) appWriter.current?.published(); })
				.catch(() => { /* A missing receipt must never announce a published edition. */ });
		}
		setPollUnavailable(false);
		setPhase('');
		setNotice(result.publicationPending ? t('Publication is being processed.') :
			result.pendingCommit ? result.publicationStatus === 'draft' ? t('Draft saved') : t('Published') : t('Project information saved.'));
		try {
			assertCurrent();
			if (editorDraftService.listDirty(projectId!).length || (await gitService.getChanges(projectId!)).length)
				throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
			if (result.pendingCommit && result.pendingCommit === await gitService.getHeadOid(projectId!)) return;
			const fetched = await gitSyncService.fetchForMerge(projectId!, secrets, signal);
			if (!fetched) throw new Error(t('The remote version is unavailable'));
			try {
				signal.throwIfAborted(); assertCurrent();
				if (result.pendingCommit && fetched.remoteOid !== result.pendingCommit)
					throw new Error(t('The remote version changed. Pull it from Git history.'));
				const merged = await gitService.mergeBranch(projectId!, fetched.temporaryBranch, user);
				signal.throwIfAborted(); assertCurrent();
				if (merged.status !== 'merged')
					throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
				if (editorDraftService.listDirty(projectId!).length)
					throw new Error(t('Your local changes have been retained. Pull the remote version from Git history.'));
				// mergeBranch already checks out the merged tree. A reset here could
				// erase a file written by Lin while the network request was pending.
				await gitSyncService.markFetchedSynced(projectId!, fetched);
			} finally { await gitSyncService.discardFetched(projectId!, fetched.temporaryBranch); }
		} catch (cause) { if (context === runtime.getCurrentContext()) setNotice(`${t('Publication was accepted. Local synchronization needs attention.')} ${cause instanceof Error ? cause.message : t('Project update unavailable')}`); }
		finally {
			operationRelease?.();
			if (releaseActivity.current === operationRelease) releaseActivity.current = undefined;
			if (context === runtime.getCurrentContext()) { accepting.current = false; setSynchronizing(false); setBusy(false); setEpoch(value => value + 1); }
		}
	};
	const checkResult = async () => {
		if (!unconfirmed || checking) return;
		const context = runtime.getCurrentContext();
		setChecking(true); setNotice(t('Checking publication...'));
		try {
			const result = await savePublication(unconfirmed, new AbortController().signal, true);
			setUnconfirmed(null); await accept(result);
		} catch (cause) { if (context === runtime.getCurrentContext()) setNotice(t(cause instanceof Error ? cause.message : 'Project update unavailable')); }
		finally { if (context === runtime.getCurrentContext()) setChecking(false); }
	};
	useEffect(() => {
		if (!pending?.publicationPending || !pending.pendingCommit || !project?.management) return;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		let failures = 0;
		let polls = 0;
		const poll = async () => {
			try {
				const context = runtime.getCurrentContext();
				const session = await loadRinspaceSession(globalThis.fetch, controller.signal);
				if (controller.signal.aborted || context !== runtime.getCurrentContext() ||
					session.user.id !== context?.identity.actorId) return;
				const response = await publicationRead(`/api/content/${encodeURIComponent(project.management!.slug)}/publication-progress`, controller.signal);
				if (!response.ok) throw new Error('Publication status unavailable');
				failures = 0; setPollUnavailable(false);
				// The progress API returns 204 after a publication has settled. The
				// author may reach this poll after the last progress event disappeared.
				// Only the exact active HTML/PDF pair can confirm that case.
				let verifyActivation = response.ok && response.status === 204;
				if (response.ok && response.status !== 204) {
					const value = await response.json() as PublicationProgress;
					if (value.author?.sourceCommit === pending.pendingCommit) {
						verifyActivation = value.state === 'published' || value.state === 'activating';
						if (value.state === 'queued') setNotice(t('Waiting for typesetting...'));
						else if (value.state === 'validating' || value.state === 'awaiting_event') setNotice(t('Checking publication...'));
						else if (value.state === 'running') setNotice(t('Generating document and PDF...'));
						else if (value.state === 'activating' || value.state === 'failed') {
							const diagnostics = value.author?.diagnostics;
							const pdf = Array.isArray(diagnostics) ? diagnostics.find(item =>
								item?.source === 'publication' && item.code?.startsWith('publication.pdf_'))?.code : undefined;
							if (pdf === 'publication.pdf_failed' || pdf === 'publication.pdf_unavailable') {
								setNotice(pdf === 'publication.pdf_unavailable'
									? t('PDF compiler temporarily unavailable. Your manuscript is saved. Try publishing again later.')
									: t('PDF generation failed. Your manuscript is saved. Try publishing again.'));
								setPending(null);
								return;
							}
							if (pdf === 'publication.pdf_retrying') setNotice(t('PDF compiler temporarily unavailable. Retrying automatically. No need to publish again.'));
							else if (pdf === 'publication.pdf_preparing') setNotice(t('Preparing and verifying the PDF...'));
							else setNotice(t('Activating publication...'));
							if (pdf === 'publication.pdf_preparing' || pdf === 'publication.pdf_retrying') verifyActivation = false;
						}
						else if (value.state === 'reconciliation_required') { setNotice(t('Publication needs attention. Your manuscript is saved.')); setPollUnavailable(true); return; }
						if (value.state === 'failed' || value.state === 'superseded') { setNotice(value.failure?.message || t('Publication failed')); setPending(null); return; }
					}
				}
				if (verifyActivation) {
					if (await publicationIsActive(project, pending.pendingCommit!, pending.publicationStatus || 'published', controller.signal)) {
						if (!controller.signal.aborted) {
							if (pending.publicationStatus !== 'draft') appWriter.current?.published();
							setNotice(pending.publicationStatus === 'draft' ? t('Draft saved') : t('Published'));
							setEpoch(value => value + 1);
							setPending(null); return;
						}
					}
				}
			} catch {
				if (controller.signal.aborted) return;
				setPollUnavailable(true);
				setNotice(t('Publication status is temporarily unavailable. Your manuscript is saved.'));
				if (++failures >= 3) return;
			}
			if (!controller.signal.aborted) timer = setTimeout(() => void poll(), ++polls < 5 ? 1000 : 3000);
		};
		void poll();
		return () => { controller.abort(); clearTimeout(timer); };
	}, [pending, project, runtime, pollVersion]);
	if (!project?.management) return null;
	return <>
		{inApp && projectId && <RinspaceWritingFocus projectId={projectId}
			markdown={project.management.sourceFormat === 'markdown'} book={project.contentType === 'book'}
			title={project.management.untitled ? undefined : project.name} />}
		{projectId && runtime.getCurrentContext()?.identity.actorId && <RinspaceLegacyDraftRecovery key={`${projectId}:${runtime.getCurrentContext()!.identity.actorId}`}
			actorId={runtime.getCurrentContext()!.identity.actorId} projectId={projectId} project={project} />}
		<button type='button' className='button primary editor-tab-action' aria-haspopup='dialog' aria-expanded={open}
			title={notice || t('Publish')} onClick={() => setOpen(true)}>
			<svg width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor'
				strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
				{busy || pending || synchronizing
					? <path d='M4 12h.5M12 12h.5M20 12h.5' strokeWidth='4' />
					: <path d='M21 3 9 15m12-12-7 18-5-6-6-5 18-7Z' />}
			</svg>
			{t('Publish')}
		</button>
		<Modal isOpen={open} onClose={() => { if (!busy || pending || synchronizing || phase === t('Checking publication...')) setOpen(false); }} title={t('Publish')} size='large' closeOnClickOutside={false}
			headerActions={<RinspacePublicationMeta project={project} />}>
			{notice && <p className='ui-message' role='status'>{notice}</p>}
			{(pending || phase === t('Checking publication...')) && <p className='ui-meta'>{t('You can close this panel; publication will continue.')}</p>}
			{pending && pollUnavailable && <button type='button' className='button secondary' onClick={() => setPollVersion(value => value + 1)}>{t('Check publication status')}</button>}
			{unconfirmed && <div className='ui-stack'><p>{unconfirmed.title}</p><button type='button' className='button secondary' disabled={checking} onClick={() => void checkResult()}>{t('Check publication status')}</button></div>}
			{!pending && !unconfirmed && <RinspaceProjectEdit project={project} appWriter={inApp} onClose={() => setOpen(false)}
				onSaved={accept} beforeSave={prepareSource} saveProject={savePublication} disabled={synchronizing} busyLabel={synchronizing ? t('Updating local copy...') : phase} publishSource onBusyChange={value => { if (!value && accepting.current) return; setBusy(value); if (!value) { release(); setPhase(''); } }} />}
		</Modal>
	</>;
}
