// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Compartment, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { hostFileEditOrigin, hostFileEditorService } from '@/services/HostFileEditorService';
import { changedSymbol, type LinkedEdit } from './RinspaceAgentRefactor';
import type { RinspaceAgentToolHost } from './RinspaceAgentTools';
import { goToSource } from './RinspaceAgentSourcesModel';

const slot = new Compartment();
type Change = { from: string; to: string };

export function AgentRelated({ host, path, acquire, disabled, pause }: {
	host: Omit<RinspaceAgentToolHost, 'runId'>; path?: string;
	acquire: () => (() => void) | undefined;
	disabled: boolean; pause: () => void;
}) {
	const [change, suggest] = useState<{ path: string; change: Change }>();
	const [hits, show] = useState<LinkedEdit[]>([]);
	const [selected, visit] = useState<LinkedEdit>();
	const [notice, warn] = useState('');
	const ignore = useRef(new Set<string>());
	const current = useRef(host);
	useLayoutEffect(() => { current.current = host; }, [host]);
	useEffect(() => {
		const active = hostFileEditorService.activeEditor(host.projectId);
		const view = active?.adapter.element && EditorView.findFromDOM(active.adapter.element);
		if (!view || !path || !/\.(?:tex|md|typ)$/i.test(path)) return;
		let first: { text: string; line: number } | undefined;
		let timer: ReturnType<typeof setTimeout>;
		const listener = EditorView.updateListener.of(update => {
			if (!update.docChanged || !update.transactions.some(tr => !tr.annotation(hostFileEditOrigin) &&
				(tr.isUserEvent('input') || tr.isUserEvent('delete')))) return;
			const before = update.startState.doc.lineAt(update.startState.selection.main.head);
			const after = update.state.doc.lineAt(update.state.selection.main.head);
			if (before.number !== after.number || before.length > 4096 || after.length > 4096) return;
			clearTimeout(timer);
			if (first?.line !== before.number) first = { text: before.text, line: before.number };
			timer = setTimeout(() => {
				const change = first && changedSymbol(path, first.text, after.text);
				first = undefined;
				if (!change || ignore.current.has(JSON.stringify([path, change]))) return;
				show([]); visit(undefined); warn('');
				suggest({ path, change });
			}, 750);
		});
		view.dispatch({ effects: slot.get(view.state) ? slot.reconfigure(listener) : StateEffect.appendConfig.of(slot.of(listener)) });
		return () => {
			clearTimeout(timer);
			if (view.dom.isConnected && slot.get(view.state)) view.dispatch({ effects: slot.reconfigure([]) });
		};
	}, [host.projectId, path]);
	useEffect(() => {
		let live = true;
		if (!change || change.path !== path || disabled) return;
		void import('./RinspaceAgentTools').then(({ relatedEdits }) => {
			const source = current.current;
			return relatedEdits({ ...source, runId: 'preview', isActive: () => live && source.isActive() }, change.path, change.change);
		}).then(result => { if (live) show(result); }).catch(() => {});
		return () => { live = false; };
	}, [change, disabled, path]);
	if (!change || disabled || change.path !== path || !hits.length) return null;
	const update = async () => {
		if (!selected || disabled) return;
		const release = acquire();
		if (!release) return;
		try {
			const { applyRelated } = await import('./RinspaceAgentTools');
			await applyRelated({ ...host, runId: 'reference-' + crypto.randomUUID() }, selected, change.change);
			suggest(undefined);
		} catch { warn('引用已变化，请重新核对。'); }
		finally { release(); }
	};
	return <details className="lin-review">
		<summary>关联引用 · {change.change.from} → {change.change.to}</summary>
		{hits.map((hit, i) => <div key={i}>
			<button type="button" onClick={async () => {
				const { path, fileId, expectedSha256, edits } = hit.item;
				const ok = await goToSource(host.projectId, { path, id: fileId, digest: expectedSha256,
					line: edits[0].startLine }).catch(() => false);
				if (ok) visit(hit); else warn('引用已变化，请重新核对。');
			}}>{hit.item.path} · {hit.item.edits[0].startLine} · {hit.excerpt}</button>
			{hit === selected && <button type="button" onClick={() => void update()}>只更新这一处</button>}
		</div>)}
		<button type="button" onClick={() => {
			ignore.current.add(JSON.stringify([change.path, change.change])); suggest(undefined);
		}}>忽略</button>
		<button type="button" onClick={pause}>停用关联建议</button>
		{notice && <small role="status">{notice}</small>}
	</details>;
}
