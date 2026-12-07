// src/components/app/ProjectApp.tsx
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { t } from '@/i18n';
import { createNamedLogger } from '@/logging';
import { typesetterRegistryService } from '../../services/TypesetterRegistryService';
import { pluginRegistry } from '../../plugins/PluginRegistry';
import { useAuth } from '../../hooks/useAuth';
import { useWheelScroll } from '../../hooks/useWheelScroll';
import { useDiskBackup } from '../../hooks/useDiskBackup';
import { useTheme } from '../../hooks/useTheme';
import type { Project, ProjectType, ProjectGroup } from '../../types/projects';
import type { WorkspaceCatalogProject } from '../../workspace/contracts';
import {
	canSelectRemoteProjectSource,
	resolveVisibleProjectSource,
	type ProjectSource,
	type ProjectSourceAccountState,
} from '../../workspace/ProjectSourcePolicy';
import {
	isValidYjsUrl,
	buildUrlWithFragments,
	parseUrlFragments,
	pushHash,
} from '../../utils/urlUtils';
import BackupDiscoveryModal from '../backup/BackupDiscoveryModal';
import BackupStatusIndicator from '../backup/BackupStatusIndicator';
import Modal from '../common/Modal';
import ResizablePanel from '../common/ResizablePanel';
import ExportAccountModal from '../profile/ExportAccountModal';
import ProfileSettingsModal, {
	type ProfileSettingsTab,
} from '../profile/ProfileSettingsModal';
import UserDropdown from '../profile/UserDropdown';
import ProjectExportModal from '../project/ProjectExportModal';
import ProjectDeleteModal from '../project/ProjectDeleteModal';
import ProjectForm from '../project/ProjectForm';
import ProjectImportModal from '../project/ProjectImportModal';
import ProjectList from '../project/ProjectList';
import ProjectPanel from '../project/ProjectPanel';
import SettingsButton from '../settings/SettingsButton';
import PrivacyModal from '../common/PrivacyModal';
import DeleteAccountModal from '../profile/DeleteAccountModal';
import GuestUpgradeBanner from '../auth/GuestUpgradeBanner';
import GuestUpgradeModal from '../auth/GuestUpgradeModal';
import { NewProjectIcon } from '../common/Icons';
import FooterLinks from '../common/FooterLinks';
import ServiceStatusBanner from '../common/ServiceStatusBanner';
import QuotaBanner from '../common/QuotaBanner';

const moduleLog = createNamedLogger('ProjectApp');
const PROJECT_SOURCE_STORAGE_KEY = 'texlyre-project-source-tab';

interface ProjectManagerProps {
	onOpenProject: (
		docUrl: string,
		projectName?: string,
		projectDescription?: string,
		projectType?: ProjectType,
		projectGroup?: ProjectGroup,
		projectId?: string,
	) => void;
	onOpenManagedProject?: (project: WorkspaceCatalogProject) => Promise<void>;
	onLogout: () => void;
}

const ProjectApp: React.FC<ProjectManagerProps> = ({
	onOpenProject,
	onOpenManagedProject,
	onLogout,
}) => {
	const rinspaceLogo = `${__BASE_PATH__}/assets/brand/rinspace-mark-128.png`;
	const {
		user,
		getProjects,
		createProject,
		updateProject,
		deleteProject,
		toggleFavorite,
		isGuestUser,
	} = useAuth();
	const { currentThemePlugin, currentLayout } = useTheme();
	const {
		discoveredProjects,
		showDiscoveryModal,
		dismissDiscovery,
		getRootHandle,
	} = useDiskBackup();
	const backupRootHandle = getRootHandle();
	const projectHomeSource = pluginRegistry.getWorkspaceExtensions().projectHome;
	const projectCatalog = pluginRegistry.getWorkspaceExtensions().catalog;
	const [hasRemoteProjects, setHasRemoteProjects] = useState(
		() => Boolean(onOpenManagedProject && projectHomeSource?.isEnabled()),
	);
	const [remoteAccountState, setRemoteAccountState] =
		useState<ProjectSourceAccountState>(() =>
			projectCatalog?.getAccount ? 'checking' : 'authenticated',
		);
	const [activeProjectSource, setActiveProjectSource] = useState<ProjectSource>(
		() => {
			if (!onOpenManagedProject || !projectHomeSource?.isEnabled()) return 'local';
			if (projectHomeSource.getStartupCreateRequest?.()) return 'remote';
			try { return localStorage.getItem(PROJECT_SOURCE_STORAGE_KEY) === 'local' ? 'local' : 'remote'; } catch { return 'remote'; }
		},
	);
	const remoteSourceAvailable = canSelectRemoteProjectSource(
		hasRemoteProjects,
		remoteAccountState,
	);
	const visibleProjectSource = resolveVisibleProjectSource(
		hasRemoteProjects,
		activeProjectSource,
		remoteAccountState,
	);

	const [projects, setProjects] = useState<Project[]>([]);
	const [isLoading, setIsLoading] = useState(true);
	const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
	const [availableTags, setAvailableTags] = useState<string[]>([]);
	const [availableTypes, setAvailableTypes] = useState<string[]>([]);
	const [availableGroups, setAvailableGroups] = useState<string[]>([]);
	const [localSearchQuery, setLocalSearchQuery] = useState('');
	const [remoteSearchQuery, setRemoteSearchQuery] = useState('');
	// The provider may finish registration after this component first mounts.
	// Keep its startup request live until the user explicitly opens/closes it.
	const [remoteCreateOverride, setRemoteCreateRequested] = useState<boolean>();
	const remoteCreateRequested = remoteCreateOverride ??
		Boolean(projectHomeSource?.isEnabled() && projectHomeSource.getStartupCreateRequest?.());
	const [remoteRefreshEpoch, setRemoteRefreshEpoch] = useState(0);
	const [selectedTag, setSelectedTag] = useState('');
	const [selectedType, setSelectedType] = useState('');
	const [selectedGroup, setSelectedGroup] = useState('');
	const [sidebarWidth, setSidebarWidth] = useState(
		currentLayout?.defaultFileExplorerWidth || 250,
	);
	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

	const headerRightRef = useWheelScroll<HTMLDivElement>();
	const [showProfileModal, setShowProfileModal] = useState(false);
	const [profileTab, setProfileTab] = useState<ProfileSettingsTab>('account');
	const [showAccountExportModal, setShowAccountExportModal] = useState(false);
	const [showCreateModal, setShowCreateModal] = useState(false);
	const [showEditModal, setShowEditModal] = useState(false);
	const [showDeleteModal, setShowDeleteModal] = useState(false);
	const [showGuestUpgradeModal, setShowGuestUpgradeModal] = useState(false);
	const [currentProject, setCurrentProject] = useState<Project | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showImportModal, setShowImportModal] = useState(false);
	const [showExportModal, setShowExportModal] = useState(false);
	const [showMultiDeleteModal, setShowMultiDeleteModal] = useState(false);
	const [isDeleteAccountModalOpen, setIsDeleteAccountModalOpen] =
		useState(false);
	const [selectedProjectsForExport, setSelectedProjectsForExport] = useState<
		Project[]
	>([]);
	const [selectedProjectsForDelete, setSelectedProjectsForDelete] = useState<
		Project[]
	>([]);
	const [showPrivacy, setShowPrivacy] = useState(false);

	useEffect(() => {
		const updateAvailability = () => {
			setHasRemoteProjects(
				Boolean(onOpenManagedProject && projectHomeSource?.isEnabled()),
			);
		};
		updateAvailability();
		return projectHomeSource?.subscribe(() => {
			updateAvailability();
			setRemoteSearchQuery('');
		});
	}, [onOpenManagedProject, projectHomeSource]);

	useEffect(() => {
		const controller = new AbortController();
		const accountState =
			!onOpenManagedProject || !projectHomeSource?.isEnabled()
				? Promise.resolve<ProjectSourceAccountState>('anonymous')
				: !projectCatalog?.getAccount
					? Promise.resolve<ProjectSourceAccountState>('authenticated')
					: projectCatalog
							.getAccount(controller.signal)
							.then<ProjectSourceAccountState>((account) =>
								account ? 'authenticated' : 'anonymous',
							);
		void accountState
			.then((state) => {
				if (!controller.signal.aborted)
					setRemoteAccountState(state);
			})
			.catch((cause: unknown) => {
				if (controller.signal.aborted) return;
				moduleLog.warn('Failed to determine the managed project account:', cause);
				setRemoteAccountState('unavailable');
			});
		return () => controller.abort();
	}, [onOpenManagedProject, projectCatalog, projectHomeSource]);

	useEffect(() => {
		if (!projectCatalog?.isEnabled() || !projectCatalog.prefetch) return;
		const warm = () => projectCatalog.prefetch?.();
		if ('requestIdleCallback' in window) {
			const idle = window.requestIdleCallback(warm, { timeout: 1200 });
			return () => window.cancelIdleCallback(idle);
		}
		const timer = globalThis.setTimeout(warm, 250);
		return () => globalThis.clearTimeout(timer);
	}, [projectCatalog]);

	const loadProjects = useCallback(async () => {
		try {
			setIsLoading(true);
			const userProjects = (await getProjects()).filter(
				(project) => !project.managedBinding,
			);
			setProjects(userProjects);

			const tags = new Set<string>();
			userProjects.forEach((project) => {
				project.tags?.forEach((tag) => {
					tags.add(tag);
				});
			});

			setAvailableTags(Array.from(tags));
			setAvailableTypes(
				Array.from(new Set(userProjects.map((project) => project.type))),
			);
			setAvailableGroups(
				Array.from(
					new Set(
						userProjects.map(
							(project) =>
								project.group ??
								typesetterRegistryService.get(project.compilerId ?? '')
									?.projectGroup ??
								project.type,
						),
					),
				),
			);
		} catch (error) {
			moduleLog.error('Failed to load projects:', error);
		} finally {
			setIsLoading(false);
		}
	}, [getProjects]);

	useEffect(() => {
		const timer = window.setTimeout(() => void loadProjects(), 0);
		return () => window.clearTimeout(timer);
	}, [loadProjects]);

	const handleAccountDeleted = async () => {
		setIsDeleteAccountModalOpen(false);
		await onLogout();
	};

	const handleGuestUpgradeSuccess = () => {
		setShowGuestUpgradeModal(false);
	};

	const handleMultiDeleteProjects = async (projectIds: string[]) => {
		try {
			setIsSubmitting(true);
			for (const projectId of projectIds) {
				await deleteProject(projectId);
			}
			await loadProjects();
		} catch (error) {
			moduleLog.error('Failed to delete projects:', error);
			setError(
				error instanceof Error ? error.message : t('Failed to delete projects'),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const filteredProjects = useMemo(() => {
		const query = localSearchQuery.trim().toLowerCase();
		return projects.filter(
				(project) =>
					(!query ||
						project.name.toLowerCase().includes(query) ||
						project.description.toLowerCase().includes(query) ||
						project.tags.some((tag) => tag.toLowerCase().includes(query))) &&
					(!selectedTag || project.tags.includes(selectedTag)) &&
					(!selectedType || project.type === selectedType) &&
					(!selectedGroup || (project.group ?? project.type) === selectedGroup),
			);
	}, [projects, localSearchQuery, selectedTag, selectedType, selectedGroup]);

	const handleSearch = (query: string) => setLocalSearchQuery(query);
	const handleFilterByTag = (tag: string) => setSelectedTag(tag);
	const handleFilterByType = (type: string) => setSelectedType(type);
	const handleFilterByGroup = (group: string) => setSelectedGroup(group);

	const handleCreateProject = async (projectData: {
		name: string;
		description: string;
		type: ProjectType;
		group?: ProjectGroup;
		compilerId?: string;
		tags: string[];
		docUrl?: string;
		isFavorite: boolean;
	}) => {
		try {
			setIsSubmitting(true);
			setError(null);

			const newProject = await createProject(projectData);
			setShowCreateModal(false);
			await loadProjects();

			if (newProject.docUrl) {
				sessionStorage.setItem(
					'projectMetadata',
					JSON.stringify({
						name: projectData.name,
						description: projectData.description,
						type: projectData.type,
						group: projectData.group,
						compilerId: projectData.compilerId,
					}),
				);
				onOpenProject(
					newProject.docUrl,
					newProject.name,
					newProject.description,
					newProject.type,
					newProject.group,
					newProject.id,
				);
			}
		} catch (error) {
			moduleLog.error('Failed to create project:', error);
			setError(
				error instanceof Error ? error.message : t('Failed to create project'),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleUpdateProject = async (projectData: {
		name: string;
		description: string;
		tags: string[];
		docUrl?: string;
		isFavorite: boolean;
	}) => {
		if (!currentProject) return;

		try {
			setIsSubmitting(true);
			setError(null);

			await updateProject({
				...currentProject,
				tags: projectData.tags,
				isFavorite: projectData.isFavorite,
			});
			setShowEditModal(false);
			await loadProjects();
		} catch (error) {
			moduleLog.error('Failed to update project:', error);
			setError(
				error instanceof Error ? error.message : t('Failed to update project'),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleDeleteProject = async () => {
		if (!currentProject) return;

		try {
			setIsSubmitting(true);
			await deleteProject(currentProject.id);
			setShowDeleteModal(false);
			await loadProjects();
		} catch (error) {
			moduleLog.error('Failed to delete project:', error);
			setError(
				error instanceof Error ? error.message : t('Failed to delete project'),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleToggleFavorite = async (projectId: string) => {
		try {
			await toggleFavorite(projectId);
			await loadProjects();
		} catch (error) {
			moduleLog.error('Failed to toggle favorite status:', error);
		}
	};

	const handleToggleViewMode = () => {
		setViewMode((prev) => (prev === 'grid' ? 'list' : 'grid'));
	};

	const handleExportSelected = async (selectedIds: string[]) => {
		try {
			const selectedProjects = projects.filter((p) =>
				selectedIds.includes(p.id),
			);
			setSelectedProjectsForExport(selectedProjects);
			setShowExportModal(true);
		} catch (error) {
			moduleLog.error('Error preparing export:', error);
			setError(t('Failed to prepare projects for export'));
		}
	};

	const handleDeleteSelected = async (selectedIds: string[]) => {
		try {
			const selectedProjects = projects.filter((p) =>
				selectedIds.includes(p.id),
			);
			setSelectedProjectsForDelete(selectedProjects);
			setShowMultiDeleteModal(true);
		} catch (error) {
			moduleLog.error('Error preparing delete:', error);
			setError(t('Failed to prepare projects for deletion'));
		}
	};

	const openCreateModal = () => {
		setError(null);
		setShowCreateModal(true);
	};

	const openImportModal = () => {
		setError(null);
		setShowImportModal(true);
	};

	const handleProjectsImported = async () => {
		await loadProjects();
	};

	const handleDiscoveryImport = async () => {
		dismissDiscovery();
		await loadProjects();
	};

	const openEditModal = (project: Project) => {
		setError(null);
		setCurrentProject(project);
		setShowEditModal(true);
	};

	const openDeleteModal = (project: Project) => {
		setError(null);
		setCurrentProject(project);
		setShowDeleteModal(true);
	};

	const handleOpenDefault = (project: Project) => {
		if (!project.docUrl) {
			moduleLog.error('Project has no document URL:', project);
			setError(
				t(
					'This project has no associated document. Please try creating a new project',
				),
			);
			return;
		}

		if (!isValidYjsUrl(project.docUrl)) {
			moduleLog.error('Invalid document URL format:', project.docUrl);
			setError(
				t('Invalid document URL format: {url}', { url: project.docUrl }),
			);
			return;
		}

		// This builds URL with last opened file/doc if available
		let finalUrl = project.docUrl;
		if (project.lastOpenedDocId || project.lastOpenedFilePath) {
			const currentFragment = parseUrlFragments(finalUrl);
			const newUrl = buildUrlWithFragments(
				currentFragment.yjsUrl,
				project.lastOpenedDocId,
				project.lastOpenedFilePath,
			);
			finalUrl = newUrl;
		}

		onOpenProject(
			finalUrl,
			project.name,
			project.description,
			project.type,
			project.group,
			project.id,
		);
	};

	const openProject = async (project: Project) => {
		if (!project.docUrl) {
			moduleLog.error('Project has no document URL:', project);
			setError(
				t(
					'This project has no associated document. Please try creating a new project',
				),
			);
			return;
		}

		if (!isValidYjsUrl(project.docUrl)) {
			moduleLog.error('Invalid document URL format:', project.docUrl);
			setError(
				t('Invalid document URL format: {url}', { url: project.docUrl }),
			);
			return;
		}

		onOpenProject(
			project.docUrl,
			project.name,
			project.description,
			project.type,
			project.group,
			project.id,
		);
	};

	const handleSidebarResize = (width: number) => {
		setSidebarWidth(width);
	};

	const selectProjectSource = (source: ProjectSource) => {
		if (source === 'remote' && !remoteSourceAvailable) return;
		setActiveProjectSource(source);
		setMobileSidebarOpen(false);
		try { localStorage.setItem(PROJECT_SOURCE_STORAGE_KEY, source); } catch { /* Optional preference. */ }
	};

	const handleProjectSourceKeyDown = (
		event: React.KeyboardEvent<HTMLButtonElement>,
		source: ProjectSource,
	) => {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		const nextSource: ProjectSource = source === 'remote' ? 'local' : 'remote';
		if (nextSource === 'remote' && !remoteSourceAvailable) return;
		selectProjectSource(nextSource);
		document.getElementById(`project-source-tab-${nextSource}`)?.focus();
	};

	return (
		<div className={`app-container ${currentThemePlugin?.id || 'default'}`}>
			{isGuestUser(user) && (
				<GuestUpgradeBanner
					onOpenUpgradeModal={() => setShowGuestUpgradeModal(true)}
				/>
			)}
			<ServiceStatusBanner />
			<QuotaBanner />
			<header data-role='projects'>
				<div className='header-left ui-actions'>
					<h1>{t('Projects')}</h1>
				</div>

				<div className='header-center'>
					<a href='https://rinspace.com/' target='_blank' rel='noreferrer'>
						<img src={rinspaceLogo} className='logo' alt={t('Rinspace logo')} />
					</a>
				</div>

				<div className='header-right scroll-x ui-actions' ref={headerRightRef}>
					{!isGuestUser(user) && (
						<BackupStatusIndicator className='header-backup-indicator' />
					)}
					<SettingsButton className='header-settings-button' />
					<UserDropdown
						username={user?.username || ''}
						onLogout={onLogout}
						onOpenProfile={(tab) => {
							setProfileTab(tab ?? 'account');
							setShowProfileModal(true);
						}}
						onOpenExport={() => setShowAccountExportModal(true)}
						onOpenDeleteAccount={() => setIsDeleteAccountModalOpen(true)}
						onOpenUpgrade={() => setShowGuestUpgradeModal(true)}
						isGuest={isGuestUser(user)}
					/>
				</div>
			</header>

			<div className='main-content'>
				<div className='project-source-shell'>
					<div
						className='project-source-tabs ui-tab-list'
						data-variant='switcher'
						role='tablist'
						aria-label={t('Projects')}
					>
						{remoteSourceAvailable && (
							<button
								id='project-source-tab-remote'
								type='button'
								role='tab'
								className={`ui-tab ${visibleProjectSource === 'remote' ? 'active' : ''}`}
								aria-selected={visibleProjectSource === 'remote'}
								aria-controls='project-source-panel-remote'
								tabIndex={visibleProjectSource === 'remote' ? 0 : -1}
								onClick={() => selectProjectSource('remote')}
								onKeyDown={(event) =>
									handleProjectSourceKeyDown(event, 'remote')
								}
							>
								{projectHomeSource?.label}
							</button>
						)}
						<button
							id='project-source-tab-local'
							type='button'
							role='tab'
							className={`ui-tab ${visibleProjectSource === 'local' ? 'active' : ''}`}
							aria-selected={visibleProjectSource === 'local'}
							aria-controls='project-source-panel-local'
							tabIndex={visibleProjectSource === 'local' ? 0 : -1}
							onClick={() => selectProjectSource('local')}
							onKeyDown={(event) =>
								handleProjectSourceKeyDown(event, 'local')
							}
						>
							Local
						</button>
						<button
							type='button'
							className='button secondary project-source-sidebar-toggle'
							aria-controls='project-source-body'
							aria-expanded={mobileSidebarOpen}
							onClick={() => setMobileSidebarOpen((open) => !open)}
						>
							{t('Projects')}
						</button>
					</div>

					<div id='project-source-body' className='project-source-body' data-sidebar-open={mobileSidebarOpen}>
						<ResizablePanel
							direction='horizontal'
							width={sidebarWidth}
							minWidth={currentLayout?.minFileExplorerWidth || 200}
							maxWidth={currentLayout?.maxFileExplorerWidth || 500}
							onResize={handleSidebarResize}
							className='sidebar-container'
						>
							{visibleProjectSource === 'remote' ? (
								projectHomeSource && onOpenManagedProject && <projectHomeSource.Sidebar
									searchQuery={remoteSearchQuery}
									onSearch={setRemoteSearchQuery}
									onCreate={() => { setRemoteCreateRequested(true); setMobileSidebarOpen(false); }}
									onRefresh={() => setRemoteRefreshEpoch((epoch) => epoch + 1)}
									onOpenProject={onOpenManagedProject}
								/>
							) : (
								<ProjectPanel
									onCreateProject={openCreateModal}
									onImportProject={openImportModal}
									onSearch={handleSearch}
									onFilterByTag={handleFilterByTag}
									onFilterByType={handleFilterByType}
									onFilterByGroup={handleFilterByGroup}
									onOpenProject={openProject}
									searchQuery={localSearchQuery}
									selectedTag={selectedTag}
									selectedType={selectedType}
									projects={projects}
									availableTags={availableTags}
									availableTypes={availableTypes}
									availableGroups={availableGroups}
								/>
							)}
						</ResizablePanel>

						<div className='editor-container project-source-content'>
							{error && (
								<div
									className='ui-message'
									data-tone='error'
									style={{
										padding: '1rem',
										margin: '1rem',
										borderRadius: '4px',
									}}
								>
									{error}
								</div>
							)}

							{visibleProjectSource === 'remote' && onOpenManagedProject ? (
								<div
									id='project-source-panel-remote'
									className='project-source-panel'
									role='tabpanel'
									aria-labelledby='project-source-tab-remote'
								>
									{projectHomeSource && <projectHomeSource.Content
										searchQuery={remoteSearchQuery}
										createRequested={remoteCreateRequested}
										refreshEpoch={remoteRefreshEpoch}
										onCloseCreate={() => setRemoteCreateRequested(false)}
										onOpenProject={onOpenManagedProject}
									/>}
								</div>
							) : (
								<section
									id='project-source-panel-local'
									className='project-source-panel'
									data-role='local-projects'
									role='tabpanel'
									aria-labelledby='project-source-tab-local'
								>
									{isLoading ? (
										<div className='ui-loading-state' data-fill='true'>
											<div className='loading-spinner' />
											<p>{t('Loading projects...')}</p>
										</div>
									) : (
										<ProjectList
											projects={filteredProjects}
											onOpenProject={openProject}
											onOpenProjectDefault={handleOpenDefault}
											onEditProject={openEditModal}
											onDeleteProject={openDeleteModal}
											onToggleFavorite={handleToggleFavorite}
											onToggleViewMode={handleToggleViewMode}
											onExportSelected={handleExportSelected}
											onDeleteSelected={handleDeleteSelected}
											viewMode={viewMode}
										/>
									)}
								</section>
							)}
						</div>
					</div>
				</div>
				<ProjectExportModal
					isOpen={showExportModal}
					onClose={() => setShowExportModal(false)}
					selectedProjects={selectedProjectsForExport}
				/>

				<ProjectDeleteModal
					isOpen={showMultiDeleteModal}
					onClose={() => setShowMultiDeleteModal(false)}
					selectedProjects={selectedProjectsForDelete}
					onDeleteProjects={handleMultiDeleteProjects}
				/>
			</div>

			<footer>
				<FooterLinks
					onShowPrivacy={() => {
						pushHash('privacy-policy');
						setShowPrivacy(true);
					}}
				/>
			</footer>

			<PrivacyModal
				isOpen={showPrivacy}
				onClose={() => {
					setShowPrivacy(false);
					if (window.location.hash === '#privacy-policy') {
						history.back();
					}
				}}
			/>

			<Modal
				isOpen={showCreateModal}
				onClose={() => setShowCreateModal(false)}
				title={t('Create New Project')}
				icon={NewProjectIcon}
			>
				{error && (
					<div className='form-error' style={{ marginBottom: '1rem' }}>
						{error}
					</div>
				)}
				<ProjectForm
					onSubmit={handleCreateProject}
					onCancel={() => setShowCreateModal(false)}
					isSubmitting={isSubmitting}
				/>
			</Modal>

			<Modal
				isOpen={showEditModal}
				onClose={() => setShowEditModal(false)}
				title={t('Edit Project')}
			>
				{error && (
					<div className='form-error' style={{ marginBottom: '1rem' }}>
						{error}
					</div>
				)}
				{currentProject && (
					<ProjectForm
						project={currentProject}
						onSubmit={handleUpdateProject}
						onCancel={() => setShowEditModal(false)}
						isSubmitting={isSubmitting}
						disableNameAndDescription={true}
					/>
				)}
			</Modal>

			<Modal
				isOpen={showDeleteModal}
				onClose={() => setShowDeleteModal(false)}
				title={t('Delete Project')}
				size='small'
			>
				<div className='delete-confirmation'>
					<p>
						{t('Are you sure you want to delete the project "{projectName}"?', {
							projectName: currentProject?.name || '',
						})}
					</p>
					<p className='ui-message' data-tone='warning'>
						{t('This action cannot be undone.')}
					</p>

					<div
						className='ui-actions'
						data-variant='modal'
						data-align='end'
						data-cross='stretch'
					>
						<button
							type='button'
							className='button secondary'
							onClick={() => setShowDeleteModal(false)}
							disabled={isSubmitting}
						>
							{t('Cancel')}
						</button>
						<button
							type='button'
							className='button danger'
							onClick={handleDeleteProject}
							disabled={isSubmitting}
						>
							{isSubmitting ? t('Deleting...') : t('Delete Project')}
						</button>
					</div>
				</div>
			</Modal>

			{/* Guest users cannot access profile/account features */}
			{!isGuestUser(user) && (
				<>
					<ProfileSettingsModal
						isOpen={showProfileModal}
						onClose={() => setShowProfileModal(false)}
						initialTab={profileTab}
					/>

					<ExportAccountModal
						isOpen={showAccountExportModal}
						onClose={() => setShowAccountExportModal(false)}
						showProjectSelection={false}
					/>

					<DeleteAccountModal
						isOpen={isDeleteAccountModalOpen}
						onClose={() => setIsDeleteAccountModalOpen(false)}
						onAccountDeleted={handleAccountDeleted}
						onOpenExport={() => setShowAccountExportModal(true)}
					/>
				</>
			)}

			{isGuestUser(user) && (
				<GuestUpgradeModal
					isOpen={showGuestUpgradeModal}
					onClose={() => setShowGuestUpgradeModal(false)}
					onUpgradeSuccess={handleGuestUpgradeSuccess}
				/>
			)}

			<ProjectImportModal
				isOpen={showImportModal}
				onClose={() => setShowImportModal(false)}
				onProjectsImported={handleProjectsImported}
				onOpenProject={onOpenProject}
			/>

			{/* Guest users cannot access backup features */}
			{!isGuestUser(user) && backupRootHandle && (
				<>
					<BackupDiscoveryModal
						isOpen={showDiscoveryModal}
						onClose={dismissDiscovery}
						rootHandle={backupRootHandle}
						discoveredProjects={discoveredProjects}
						onProjectsImported={handleDiscoveryImport}
					/>
				</>
			)}
		</div>
	);
};

export default ProjectApp;
