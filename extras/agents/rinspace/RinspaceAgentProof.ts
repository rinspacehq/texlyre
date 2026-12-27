// SPDX-License-Identifier: AGPL-3.0-or-later
import * as pdfjs from 'pdfjs-dist';
import { inspectPage, type LayoutCheck, type PaperText } from './RinspaceAgentLayout';

// Render a single frozen page. Never open a PDF URL, construct an annotation
// layer, execute document actions or evaluate document-provided scripts.
export async function renderProof(pdf: Uint8Array, page: number, expected: LayoutCheck, signal: AbortSignal) {
	signal.throwIfAborted();
	if (pdf.length > 32 * 1024 * 1024) throw new Error('预览超出限制。');
	if (!pdfjs.GlobalWorkerOptions.workerSrc)
		pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
	const task = pdfjs.getDocument({ data: pdf.slice(), enableXfa: false, useWorkerFetch: false,
		useWasm: false, maxImageSize: 4000000, stopAtErrors: true, enableHWA: false });
	const dispose = () => { void task.destroy().catch(() => {}); };
	signal.addEventListener('abort', dispose, { once: true });
	try {
		const doc = await task.promise;
		const index = Math.max(1, Math.min(doc.numPages, page));
		const selected = await doc.getPage(index);
		const unit = selected.getViewport({ scale: 1 });
		const scale = Math.min(1.8, 1400 / Math.max(unit.width, unit.height));
		if (!Number.isFinite(scale) || scale <= 0) throw new Error('PDF 页面尺寸无效。');
		const view = selected.getViewport({ scale });
		const canvas = document.createElement('canvas');
		canvas.width = Math.ceil(view.width);
		canvas.height = Math.ceil(view.height);
		signal.throwIfAborted();
		await selected.render({ canvas, viewport: view, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
		const text = await selected.getTextContent();
		const items: PaperText[] = [];
		for (const chunk of text.items.slice(0, 12000)) {
			if (!('str' in chunk)) continue;
			const [x, baseline] = unit.convertToViewportPoint(chunk.transform[4], chunk.transform[5]);
			items.push({ x, y: baseline - chunk.height, h: chunk.height, w: chunk.width, value: chunk.str });
		}
		signal.throwIfAborted();
		const alerts = inspectPage(index, unit.width, unit.height, items, expected);
		if (text.items.length > 12000 || unit.rotation)
			alerts.push({ reason:'当前页有旋转或文本过多，位置需人工复核。' });
		return { page:index, total:doc.numPages, width:unit.width, height:unit.height, alerts, canvas };
	} finally {
		signal.removeEventListener('abort', dispose);
		await task.destroy().catch(() => {});
	}
}
