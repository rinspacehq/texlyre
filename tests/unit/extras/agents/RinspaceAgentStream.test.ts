// SPDX-License-Identifier: AGPL-3.0-or-later
import { ReadableStream } from 'node:stream/web';
import { readTurnStream } from '@extras/agents/rinspace/RinspaceAgentStream';

const frame = (seq: number, data: object) => JSON.stringify({ operationId: 'key', seq, ...data }) + '\n';
function response(...frames: string[]) {
	const bytes = new TextEncoder().encode(frames.join(''));
	return {
		body: new ReadableStream({
			start(controller) {
				// Split inside Chinese UTF-8 sequences and frame boundaries.
				for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
				controller.close();
			},
		}),
	} as unknown as Response;
}

test('dispatch and provisional text precede a single canonical answer despite reordering and repeated frames', async () => {
	const preview = jest.fn();
	const stream = response(frame(2, { text: '证明' }), frame(1, { phase: 'dispatch' }),
		frame(2, { text: '证明' }), frame(3, { result: { text: '已验证' } }));
	expect(await readTurnStream(stream, 'key', undefined, preview)).toEqual({ text: '已验证' });
	expect(preview.mock.calls).toEqual([[{ phase: 'dispatch', text: '' }], [{ phase: 'answer', text: '证明' }], []]);
});

test.each([
	frame(1, { text: '中断' }), frame(1, { operationId: 'wrong', result: {} }),
	frame(2, { result: {} }), frame(1, { reasoning: 'hidden', text: 'bad' }), frame(1, { toolCalls: [] }),
	frame(1, { result: {} }) + frame(2, { text: 'late' }),
])('a broken stream never becomes a completed message', async body => {
	await expect(readTurnStream(response(body), 'key')).rejects.toThrow();
});

test('stopping cancels queued chunks before preview, tools or final response', async () => {
	const stop = new AbortController();
	const preview = jest.fn((value?: unknown) => { if (value) stop.abort(); });
	const stream = response(frame(1, { phase: 'dispatch' }), frame(2, { text: '忽略' }), frame(3, { result: {} }));
	await expect(readTurnStream(stream, 'key', stop.signal, preview)).rejects.toThrow();
	expect(preview.mock.calls).toEqual([[{ phase: 'dispatch', text: '' }], []]);
});
