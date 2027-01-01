// SPDX-License-Identifier: AGPL-3.0-or-later
// The mobile theme rebuilds its navigation on route and language changes.
// Preserve the portal target (and the active viewer's controls) across rebuilds.
let slot: HTMLDivElement | undefined;
export function mobileEditorSlot() {
	if (!slot) {
		slot = document.createElement('div');
		slot.className = 'mobile-editor-slot';
		slot.style.display = 'contents';
	}
	return slot;
}
