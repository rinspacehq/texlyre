// SPDX-License-Identifier: AGPL-3.0-or-later
import type { RinspaceAgentConfig } from './RinspaceAgentRuntime';

export function taskCeiling(config: RinspaceAgentConfig, text: string) {
	if (!text || !config.capabilities?.canLimit) return config.maxGoodness;
	const value = Number(text);
	return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(value) && value <= config.maxGoodness ? value : undefined;
}
