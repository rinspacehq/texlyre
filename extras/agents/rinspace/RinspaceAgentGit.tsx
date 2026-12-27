// SPDX-License-Identifier: AGPL-3.0-or-later
import { useRef, useState } from 'react';
import { gitService } from '@/services/GitService';
import { fileStoreService } from '@/services/FileStoreService';
import { saveProjectEditorDrafts } from '@/services/EditorFileSaveService';
import type { AgentCommitScope } from './RinspaceAgentCommitScope';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';
import { changedLineCounts } from './RinspaceAgentReview';

type Host = Omit<RinspaceAgentToolHost, 'runId'>;
type Push = Awaited<ReturnType<Host['prepareGitPush']>>;
type Change = { path: string; type: string; additions: number; deletions: number };
type Stage = {
	head: string | null; branch: string; changes: Change[]; scope: AgentCommitScope;
};

export function suggestMessage(changes: Change[]) {
	const verbs = new Set(changes.map(c => c.type === 'added' ? '新增' : c.type === 'deleted' ? '删除' : '修订'));
	const title = (verbs.size === 1 ? [...verbs][0] : '更新') + ' ' +
		changes.map(c => c.path).slice(0, 2).join('、') + (changes.length > 2 ? ' 等 ' + changes.length + ' 个文件' : '');
	const lines = changes.map(c => c.path + ' +' + c.additions + ' −' + c.deletions);
	return { title: title.slice(0, 180), summary: lines.join('\n'), errata: '勘误范围\n' + lines.map(line => '• ' + line).join('\n') };
}

const bytes = (s: string | ArrayBuffer) => typeof s === 'string' ? new TextEncoder().encode(s) : new Uint8Array(s);
const active = (host: Host) => host.isActive() && fileStoreService.getCurrentProjectId() === host.projectId;

async function prepare(host: Host, accepted: AgentCommitScope): Promise<Stage> {
	const project = host.projectId;
	if (!active(host) || !await gitService.isInitialized(project)) throw new Error('当前项目没有可用的 Git 仓库。');
	const scope = accepted.snapshot();
	await saveProjectEditorDrafts(project);
	const head = await gitService.getHeadOid(project);
	const branch = await gitService.getCurrentBranch(project);
	const changes: Change[] = [];
	if (!branch || !active(host)) throw new Error('需要先切回原分支。');
	for (const { path, type } of await gitService.getChanges(project)) {
		const comparison = await gitService.compareFile(project, path, head ? { kind: 'commit', oid: head } : { kind: 'empty' }, { kind: 'worktree' });
		if (!comparison || comparison.isBinary || !active(host)) throw new Error('无法安全预览此次变更。');
		const { leftContent, rightContent } = comparison;
		await scope.verify(path, type === 'added' ? null : bytes(leftContent), type === 'deleted' ? null : bytes(rightContent));
		if (typeof leftContent !== 'string' || typeof rightContent !== 'string') throw new Error('仅可提交文本变更。');
		const count = leftContent.length + rightContent.length <= 32768 ? changedLineCounts(leftContent, rightContent) : undefined;
		if (!count) throw new Error('长文件需要在 Git 面板核对差异。');
		changes.push({ path, type, ...count });
	}
	if (!changes.length || !active(host) || branch !== await gitService.getCurrentBranch(project) || head !== await gitService.getHeadOid(project))
		throw new Error('没有可提交的变更，或分支已更新。');
	return { branch, head, changes, scope };
}

export function PushDetails({ preview }: { preview: Push }) {
	return <div className="lin-review">
		<p>{preview.repositoryLabel} · {preview.repositoryId}</p>
		<p>{preview.localBranch} @ {preview.localHead.slice(0, 12)} → {preview.remoteBranch} @ {preview.remoteHead?.slice(0, 12) ?? '新分支'}</p>
		{preview.commits.map(c => <p key={c.oid}>{c.oid.slice(0, 12)} · {c.subject}</p>)}
	</div>;
}

export function AgentGit({ host, accepted, clear, canPush, pending, acquire, disabled }: {
	host: Host; accepted: AgentCommitScope; clear: () => void; canPush: boolean; pending: boolean;
	acquire: () => (() => void) | undefined; disabled: boolean;
}) {
	const lock = useRef(false);
	const [stage, stageChanges] = useState<Stage>();
	const [preview, show] = useState<Push>();
	const [message, draft] = useState('');
	const [notice, notify] = useState('');
	const [oid, committed] = useState('');
	const run = async (op: 'stage' | 'commit' | 'preview' | 'push') => {
		if (disabled || lock.current || !active(host)) return;
		const release = acquire();
		if (!release) return;
		lock.current = true;
		notify(''); show(undefined);
		try {
			if (op === 'stage' && !pending) {
				stageChanges(undefined);
				const candidate = await prepare(host, accepted);
				stageChanges(candidate);
				if (!message.trim()) draft(suggestMessage(candidate.changes).title);
			} else if (op === 'commit' && stage && !pending && message.trim()) {
				stageChanges(undefined);
				await saveProjectEditorDrafts(host.projectId);
				const oid = await gitService.commit(host.projectId, message, null, stage.scope.verify, {
					head: stage.head, branch: stage.branch, paths: stage.changes.map(c => c.path), active: () => active(host),
				});
				committed(oid); clear(); draft('');
			} else if (op === 'preview' && canPush) {
				const target = await host.prepareGitPush();
				if (!target.commits.length) { notify('没有待推送的提交。'); return; }
				show(target);
			} else if (op === 'push' && canPush && preview) {
				await host.pushGitCommits(preview);
				notify('已推送 ' + preview.commits.length + ' 项提交。');
			}
		} catch (error) {
			notify(op === 'stage' && error instanceof Error ? error.message :
				op === 'commit' ? '本地提交未确认，请核对 Git 历史并重新预览。' : '推送未确认，请核对远端状态。');
		} finally { lock.current = false; release(); }
	};
	if (!accepted.size && !oid && !message && !stage && !preview) return null;
	return <details className="lin-review lin-audit">
		<summary>提交与勘误{oid ? ' · ' + oid.slice(0, 10) : ''}</summary>
		<fieldset disabled={disabled}>
			{pending && <p>完成变更审阅后可预览本地提交。</p>}
			<button type="button" disabled={pending || !accepted.size} onClick={() => void run('stage')}>预览暂存范围</button>
			{stage && <>
				<p>{stage.branch} · {stage.head?.slice(0, 12) ?? '初始提交'}</p>
				<pre>{suggestMessage(stage.changes).summary}</pre>
				<button type="button" onClick={() => draft(suggestMessage(stage.changes).errata.slice(0, 500))}>填入勘误范围</button>
			</>}
			<textarea value={message} aria-label="本地提交说明" maxLength={500} onChange={e => draft(e.target.value)} />
			{stage && <>
				<button type="button" disabled={pending || !message.trim()} onClick={() => void run('commit')}>暂存并在本地提交</button>
				<button type="button" onClick={() => stageChanges(undefined)}>保留草稿</button>
			</>}
			{canPush && <button type="button" onClick={() => void run('preview')}>核对待推送提交</button>}
			{preview && canPush && <>
				<PushDetails preview={preview} />
				<button type="button" onClick={() => void run('push')}>仅推送这一次</button>
				<button type="button" onClick={() => show(undefined)}>取消推送</button>
			</>}
		</fieldset>
		{notice && <p role="status">{notice}</p>}
	</details>;
}
