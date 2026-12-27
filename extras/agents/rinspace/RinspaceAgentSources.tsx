// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState } from 'react';
import { sources, goToSource, type Source } from './RinspaceAgentSourcesModel';
export function AgentSources({ projectId, output }: { projectId: string; output: unknown }) {
	const [error, notice] = useState('');
	const items = sources(output);
	if (!items.length) return null;
	const jump = async (item: Source) => {
		try { if (await goToSource(projectId, item)) { notice(''); return; } }
		catch { /* The selected version is no longer accessible. */ }
		notice('来源已变化，请重新检索。');
	};
	return <div className="lin-sources">
		{items.map((item, i) => <button type="button" key={i} className="lin-copy"
			onClick={() => void jump(item)}>{item.path} · {item.line}</button>)}
		{error && <small role="status">{error}</small>}
	</div>;
}
