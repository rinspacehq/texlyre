// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from '@/i18n';
import type { WorkspaceCatalogProject } from '@/workspace/contracts';

const formats = { latex: 'LaTeX', markdown: 'Markdown', typst: 'Typst' };

export default function RinspacePublicationMeta({
	project,
}: {
	project: WorkspaceCatalogProject;
}) {
	if (!project.management) return null;
	return (
		<span className='publication-meta'>
			<span>
				{project.contentType === 'book' ? t('Book') : t('Article')} ·{' '}
				{formats[project.management.sourceFormat]}
			</span>
			<span>{project.repositoryLabel}</span>
		</span>
	);
}
