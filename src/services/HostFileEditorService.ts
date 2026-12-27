// SPDX-License-Identifier: AGPL-3.0-or-later
import { isolateHistory } from '@codemirror/commands';
import { Annotation, Transaction } from '@codemirror/state';
import type { EditorView } from 'codemirror';

import {
	applyDocumentTextEdits,
	type DocumentTextEdit,
	type HostDocumentEditOrigin,
} from './DocumentTextEdits';

export type HostFileEditResult =
	| { readonly status: 'not-open' }
	| { readonly status: 'conflict'; readonly actualContent: string }
	| { readonly status: 'updated'; readonly content: string };

export const hostFileEditOrigin = Annotation.define<HostDocumentEditOrigin>();

export interface HostEditorSelection {
	text: string;
	location: string;
}

export interface HostFileEditorAdapter {
	element?: HTMLElement;
	selection?(): HostEditorSelection | undefined;
	focus?(): void;
	read(): string;
	/** Preview the editor's serialized document without dispatching a change. */
	preview?(content: string): string;
	flush?(): void;
	apply(
		edits: readonly DocumentTextEdit[],
		origin: HostDocumentEditOrigin,
	): string;
}

export class HostFileEditorService {
	private readonly editors = new Map<string, HostFileEditorAdapter>();

	private readonly active = new Map<string, {
		fileId?: string; documentId?: string;
		adapter: Pick<HostFileEditorAdapter, 'element' | 'focus' | 'selection'>;
	}>();
	private readonly listeners = new Set<() => void>();

	subscribeActive(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}

	activeEditor(projectId: string) {
		return this.active.get(projectId);
	}

	private static key(projectId: string, fileId: string): string {
		return JSON.stringify([projectId, fileId]);
	}

	private sourceSelection(view: EditorView) {
		return {
			element: view.dom,
			focus: () => view.focus(),
			selection: () => {
				const { doc, selection } = view.state;
				const { from, to, empty } = selection.main;
				if (empty) return;
				const start = doc.lineAt(from);
				const end = doc.lineAt(to);
				return {
					text: doc.sliceString(from, to),
					location: [start.number, from - start.from + 1].join(':') +
						'–' + [end.number, to - end.from + 1].join(':'),
				};
			},
		};
	}

	// Linked Y.Text editors expose selection only; their writes and saves still
	// go through the collaboration service, never through the ordinary file adapter.
	registerDocument(projectId: string, documentId: string, view: EditorView) {
		return this.track(projectId, { documentId }, this.sourceSelection(view));
	}

	register(projectId: string, fileId: string, view: EditorView): () => void {
		return this.registerAdapter(projectId, fileId, {
			...this.sourceSelection(view),
			read: () => view.state.doc.toString(),
			apply: (edits, origin) => {
				view.dispatch({
					changes: edits.map((edit) => ({
						from: edit.from,
						to: edit.to,
						insert: edit.insert,
					})),
					annotations: [
						isolateHistory.of('full'),
						Transaction.userEvent.of('input.host'),
						hostFileEditOrigin.of(origin),
					],
				});
				return view.state.doc.toString();
			},
		});
	}

	registerAdapter(
		projectId: string,
		fileId: string,
		adapter: HostFileEditorAdapter,
	): () => void {
		const key = HostFileEditorService.key(projectId, fileId);
		this.editors.set(key, adapter);
		const detach = this.track(projectId, { fileId }, adapter, () => this.editors.get(key) === adapter);
		return () => {
			if (this.editors.get(key) === adapter) this.editors.delete(key);
			detach();
		};
	}

	private track(projectId: string, identity: { fileId: string } | { documentId: string },
		adapter: Pick<HostFileEditorAdapter, 'element' | 'focus' | 'selection'>, valid = () => true) {
		const activate = () => {
			if (!valid()) return;
			this.active.set(projectId, { ...identity, adapter });
			this.listeners.forEach(listener => listener());
		};
		adapter.element?.addEventListener('focusin', activate);
		activate();
		return () => {
			adapter.element?.removeEventListener('focusin', activate);
			if (this.active.get(projectId)?.adapter === adapter) {
				this.active.delete(projectId);
				this.listeners.forEach(listener => listener());
			}
		};
	}

	read(projectId: string, fileId: string): string | undefined {
		return this.editors
			.get(HostFileEditorService.key(projectId, fileId))
			?.read();
	}

	preview(projectId: string, fileId: string, content: string): string {
		const editor = this.editors.get(HostFileEditorService.key(projectId, fileId));
		return editor?.preview?.(content) ?? content;
	}

	collect(projectId: string): readonly { fileId: string; content: string }[] {
		return [...this.editors].flatMap(([key, editor]) => {
			const [owner, fileId] = JSON.parse(key) as [string, string];
			if (owner !== projectId) return [];
			editor.flush?.();
			return [{ fileId, content: editor.read() }];
		});
	}

	flush(projectId: string, fileId: string): void {
		this.editors.get(HostFileEditorService.key(projectId, fileId))?.flush?.();
	}

	apply(
		projectId: string,
		fileId: string,
		expectedContent: string,
		edits: readonly DocumentTextEdit[],
		origin: HostDocumentEditOrigin,
	): HostFileEditResult {
		const editor = this.editors.get(
			HostFileEditorService.key(projectId, fileId),
		);
		if (!editor) return { status: 'not-open' };
		const currentContent = editor.read();
		if (currentContent !== expectedContent) {
			return { status: 'conflict', actualContent: currentContent };
		}
		const content = applyDocumentTextEdits(currentContent, edits);
		if (editor.apply(edits, origin) !== content) {
			throw new Error(
				'The open file editor did not apply the complete host edit',
			);
		}
		return { status: 'updated', content };
	}
}

export const hostFileEditorService = new HostFileEditorService();
