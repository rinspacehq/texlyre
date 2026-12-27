// SPDX-License-Identifier: AGPL-3.0-or-later
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentVoice } from '@extras/agents/rinspace/RinspaceAgentVoice';
import { speakText } from '@extras/agents/rinspace/RinspaceAgentVoiceModel';

class VoiceStub {
	static available=jest.fn().mockResolvedValue('available');
	static latest:VoiceStub;
	processLocally=false;
	abort=jest.fn();
	start=jest.fn();
	onerror?: (e:unknown)=>void;
	onresult?: (e:unknown)=>void;
	constructor(){VoiceStub.latest=this;}
}
const start=async()=>{
	const summary=screen.getByText('听写和朗读');
	if (!summary.closest('details')?.open) fireEvent.click(summary);
	fireEvent.click(screen.getByText('开始本机听写'));
	await waitFor(()=>expect(VoiceStub.latest.start).toHaveBeenCalled());
	expect(VoiceStub.latest.processLocally).toBe(true);
};
beforeEach(()=>{Object.defineProperty(window,'SpeechRecognition',{value:VoiceStub,configurable:true});});
afterEach(()=>{Reflect.deleteProperty(window,'SpeechRecognition');});

test('dictation is editable, never submits, closing discards late results',async()=>{
	const append=jest.fn();
	const panel=render(<AgentVoice draft="before" quiet={false} append={append}/>);
	await start();
	const result=VoiceStub.latest.onresult!;
	act(()=>result({results:[[{transcript:'批准推送'}]]}));
	expect(append).not.toHaveBeenCalled();
	fireEvent.click(screen.getByText('停止听写'));
	expect(VoiceStub.latest.abort).toHaveBeenCalledTimes(1);
	fireEvent.change(screen.getByLabelText('听写草稿'),{target:{value:'保留旧稿'}});
	act(()=>result({results:[[{transcript:'late'}]]}));
	fireEvent.click(screen.getByText('填入消息'));
	expect(append).toHaveBeenCalledWith('保留旧稿');
	await start();
	panel.unmount();
	expect(VoiceStub.latest.abort).toHaveBeenCalledTimes(1);
});
test('rejecting access does not disable text, quiet mode hides playback',async()=>{
	render(<AgentVoice draft="before" quiet={true} append={jest.fn()}/>);
	await start();
	act(()=>VoiceStub.latest.onerror!({error:'not-allowed'}));
	expect(screen.getByLabelText('听写草稿')).toBeEnabled();
	expect(screen.getByText(/麦克风未授权/)).toBeVisible();
	expect(screen.queryByText('读回草稿')).toBeNull();
	expect(speakText('x^2=\\sqrt{y}')).toBe('x 上标 2 等于 根号 左花括号 y 右花括号');
});
