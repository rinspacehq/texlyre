// SPDX-License-Identifier: AGPL-3.0-or-later

// A narrow guard for clearly requested proof repairs. Never infer permission
// to edit from a match. The caller strips editor references before using it.
export function proofRepair(instruction: string, previous = false) {
	let active = previous;
	for (const clause of instruction.split(/[。！？!?\n，,；;]/)) {
		const text = clause.trim();
		if (!text) continue;
		if (/^(?:请\s*)?(?:保留|保持|不要|禁止|不改|keep\b|preserve\b|do not\b)/i.test(text)) continue;
		const edit = /(?:重写|修改|修复|修正|完善|修订|改写|补充|补全|补齐|补完|补写|纠正|添写|改|\b(?:rewrite|revise|edit|fix|complete)\b)/i.exec(text);
		if (!edit) continue;
		const target = text.slice(edit.index + edit[0].length).trim();
		if (/^(?:第[^ ]{1,12}[章节]|这一节|正文|此处)$/.test(target)) continue;
		if (!/(?:证明|论证|proofs?)(?:部分|过程|段落|段|一下|就好)?[. ]*$/i.test(target) ||
			/(?:和|以及|与|同时|还有|也改|\band\b|\bboth\b|&|、)/i.test(target)) return false;
		active = true;
	}
	return active;
}

const marker = /^\s*(?:(?:\*\*)?(?:证明|证|Proof)\s*(?:[：:.]|\*\*)|\\begin\{proof\})/i;
const statement = /^\s*(?:#{1,6}\s+|=+\s+)?(?:\*\*)?(?:证明\s|求证|命题|定理|引理|推论|Prove\b|Show that\b|Theorem\b|Lemma\b|Proposition\b|Corollary\b|\\end\{(?:lemma|theorem|proposition|corollary)\})/i;

// Protect the boundary between a statement and its explicitly marked proof.
// A large replacement preserving the original statement verbatim is fine.
// No guessing at unmarked paragraphs, no automatic rewriting of a patch.
export function changedStatement(before: string, after: string) {
	const source = before.split('\n');
	const next = after.split('\n');
	let start = 0;
	while (start < source.length && source[start] === next[start]) start++;
	if (start === source.length) return;
	let last = source.length - 1, end = next.length - 1;
	while (last >= start && end >= start && source[last] === next[end]) { last--; end--; }
	const retained = new Map<string, number>();
	for (let i = start; i <= end; i++) {
		if (statement.test(next[i])) retained.set(next[i], (retained.get(next[i]) ?? 0) + 1);
	}
	for (let i = start; i <= last; i++) {
		if (!statement.test(source[i]) || marker.test(source[i])) continue;
		let proof = i + 1;
		while (proof < source.length && !source[proof].trim()) proof++;
		if (proof < source.length && marker.test(source[proof])) {
			// Multiple proof edits can enclose other, untouched statements.
			const count = retained.get(source[i]) ?? 0;
			if (!count) return { statement: i + 1, proof: proof + 1 };
			retained.set(source[i], count - 1);
		}
	}
}

// Only a bare, singular title is ambiguous on its own. A chapter, an
// explicit selection or a request for all occurrences changes the scope.
export function bareTitle(instruction: string) {
	const text = instruction.trim();
	const quoted = text.match(/[「“《"]([^」”》"\n]{1,128})[」”》"]/u);
	if (!quoted) return;
	const around = text.replace(quoted[0], '').trim();
	if (!/^(?:请|麻烦|帮我|把|将|先|只|给|为|的|一下|中|里|部分|段落|内容|标题|正文|定理|证明|论证|补写|补充|补齐|补完|补全|改写|更正|重写|修复|修正|完善|修改|润色|改|[.。！!，,\s]|(?:please|the|fix|edit|improve|complete|rewrite|proof|of|for)\b)+$/i.test(around)) return;
	return quoted[1].trim() || undefined;
}
