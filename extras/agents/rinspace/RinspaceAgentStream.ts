// SPDX-License-Identifier: AGPL-3.0-or-later
import { reportedTurnFailure } from './RinspaceAgentProblem';
import { byteSize } from './RinspaceAgentPrompt';

export type AgentPreview = { phase: 'dispatch' | 'answer'; text: string };
export type PreviewListener = (value?: AgentPreview) => void;
type Frame = { timing?: unknown; operationId: string; seq: number; phase?: 'dispatch'; text?: string; result?: unknown; error?: string; status?: number };

// Sequence is local to one HTTP response. On reconnect we query the original
// operation receipt and replace the preview, never append to history.
export async function readTurnStream(response: Response, operation: string, signal?: AbortSignal, preview?: PreviewListener, timing?: (value: unknown) => void) {
	if (!response.body) throw new TypeError('Missing answer stream');
	const reader = response.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	const pending = new Map<number, Frame>();
	const invalid = () => new TypeError('Incomplete answer stream');
	let next = 1, bytes = 0, characters = 0, last = 0;
	let line = '', text = '';
	let result: unknown, counters: unknown;
	const cancel = () => { void reader.cancel().catch(() => {}); };
	signal?.addEventListener('abort', cancel, { once: true });
	const receive = (raw: string) => {
		let frame: Frame;
		try { frame = JSON.parse(raw); } catch { throw invalid(); }
		if (!frame || frame.operationId !== operation || !Number.isSafeInteger(frame.seq) || frame.seq < 1 ||
			frame.seq > next + 32 || Object.keys(frame).some(k => !['operationId', 'seq', 'phase', 'text', 'error', 'status', 'result', 'timing'].includes(k)))
			throw invalid();
		if (frame.seq < next || pending.has(frame.seq)) return;
		pending.set(frame.seq, frame);
		while (pending.has(next)) {
			signal?.throwIfAborted();
			const item = pending.get(next)!;
			pending.delete(next++);
			if (result !== undefined || [item.phase, item.text, item.error, item.result].filter(v => v !== undefined).length !== 1)
				throw invalid();
			if (item.error !== undefined) {
				if (typeof item.error !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(item.error) ||
					typeof item.status !== 'number' || !Number.isInteger(item.status) ||
					item.status < 400 || item.status > 599 || item.timing !== undefined) throw invalid();
				throw reportedTurnFailure(item.error);
			}
			if (item.phase === 'dispatch' && item.seq === 1) {
				preview?.({ phase: 'dispatch', text: '' });
			} else if (typeof item.text === 'string' && item.text.length) {
				characters += byteSize(item.text);
				if (characters > 4 * 1024 * 1024) throw invalid();
				text = (text + item.text).slice(-1800);
				const now = Date.now();
				if (!last || now - last > 90) {
					preview?.({ phase: 'answer', text });
					last = now;
				}
			} else if (item.result && typeof item.result === 'object') {
				result = item.result;
				counters = item.timing;
			} else throw invalid();
		}
	};
	try {
		while (true) {
			signal?.throwIfAborted();
			const { value, done } = await reader.read();
			signal?.throwIfAborted();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > 24 * 1024 * 1024) throw invalid();
			line += decoder.decode(value, { stream: true });
			const parts = line.split('\n');
			line = parts.pop()!;
			for (const part of parts) if (part.trim()) receive(part);
		}
		line += decoder.decode();
		if (line.trim()) receive(line);
		if (!result || pending.size || byteSize(JSON.stringify(result)) > 8 * 1024 * 1024) throw invalid();
		if (counters) timing?.(counters);
		return result;
	} finally {
		signal?.removeEventListener('abort', cancel);
		cancel();
		preview?.();
	}
}
