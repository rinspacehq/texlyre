// SPDX-License-Identifier: AGPL-3.0-or-later
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { RinspaceAnswer } from '@extras/agents/rinspace/RinspaceAnswer';

jest.mock("katex", () => jest.requireActual("../../node_modules/katex/dist/katex.js"));
test('answers render a mathematical Markdown subset without executing markup or fetching resources', async () => {
	const writeText = jest.fn(async () => undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	const source = '**结论** $a_1 b_2$\n\n$$\\frac{1}{2}$$\n\n- 列表\n\n|a|b|\n|---|---|\n|1|2|\n\n`$raw$`\n\n~~~md\n$raw$\n~~~\n\n<img src=x onerror=alert()> ![图](https://example.org/x)';
	const { container } = render(<RinspaceAnswer source={source} />);
	expect(container.querySelector('strong')).toHaveTextContent('结论');
	expect(container.querySelectorAll('.katex')).toHaveLength(2);
	expect(container.querySelectorAll('table tr')).toHaveLength(2);
	expect(container.querySelector('li')).toHaveTextContent('列表');
	expect(container.querySelector('pre code')).toHaveTextContent('$raw$');
	expect(container.querySelector('img,script,iframe')).toBeNull();
	fireEvent.click(screen.getByRole('button', { name: '复制原文' }));
	await waitFor(() => expect(writeText).toHaveBeenCalledWith(source));
});
