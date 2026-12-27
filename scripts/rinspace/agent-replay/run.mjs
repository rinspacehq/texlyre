// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const base = '7db08b589115b700b34f957a4888f0b416355e8a';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const chrome = process.env.CHROMIUM_BIN;
assert.ok(chrome, 'Set CHROMIUM_BIN to the reviewed local Chromium binary');
// Chromium's local debugging pipe carries only synthetic test data. Do not
// bind a debug port or open a user's existing browser profile.
async function checkPage(url, profile) {
	const browser = spawn(chrome, ['--headless', '--disable-background-networking', '--no-first-run',
		'--disable-gpu', '--user-data-dir='+profile, '--remote-debugging-pipe', 'about:blank'],
		{stdio:['ignore','ignore','ignore','pipe','pipe']});
	const end = new Promise(resolve => browser.once('close', resolve));
	let buffer = '', id = 0;
	const queue = new Map();
	let onLoad;
	const fail = () => {
		for (const reject of queue.values()) reject(null);
		queue.clear();
	};
	browser.on('error', fail);
	browser.stdio[3].on('error', fail);
	browser.stdio[4].setEncoding('utf8').on('data', data => {
		buffer += data;
		const chunks = buffer.split('\0');
		buffer = chunks.pop();
		for (const text of chunks) {
			const message = JSON.parse(text);
			if (message.method==='Page.loadEventFired') onLoad?.();
			queue.get(message.id)?.(message);
			queue.delete(message.id);
		}
	});
	function send(method, params = {}, sessionId) {
		return new Promise((resolve,reject) => {
			const current = ++id;
			const timer = setTimeout(() => {
				queue.delete(current);
				reject(new Error('Browser timeout in '+method));
			}, 12000);
			queue.set(current, msg => {
				clearTimeout(timer);
				if (msg?.result) resolve(msg.result);
				else reject(new Error('Browser failed in '+method));
			});
			browser.stdio[3].write(JSON.stringify({id:current, method, params, sessionId})+'\0');
		});
	}
	try {
		const {targetId} = await send('Target.createTarget', {url});
		const {sessionId} = await send('Target.attachToTarget', {targetId,flatten:true});
		for(let n=0;n<120;n++){
			const reply = await send('Runtime.evaluate', { expression:'window.replay', awaitPromise:true,
				returnByValue:true }, sessionId);
			assert.ok(!reply.exceptionDetails, 'fixture failed in browser');
			if (reply.result.value?.reload){
				await send('Page.enable',{},sessionId);
				let timeout;
				try {
					const loaded = new Promise((resolve,reject)=>{
						onLoad = resolve;
						timeout = setTimeout(()=>reject(new Error('review reload timed out')),12000);
					});
					await Promise.all([loaded,send('Page.reload',{},sessionId)]);
				} finally {
					clearTimeout(timeout);
					onLoad=undefined;
				}
				continue;
			}
			if (reply.result.value) return reply.result.value;
			await new Promise(r => setTimeout(r,50));
		}
		throw Error('browser fixture did not load');
	} finally {
		browser.kill('SIGTERM');
		const timer = setTimeout(() => browser.kill('SIGKILL'), 3000);
		await end;
		clearTimeout(timer);
	}
}
const temp = mkdtempSync(join(tmpdir(), 'lin-check-'));
try {
	const archive = execFileSync('git', ['archive', base, 'extras/agents/rinspace',
		'extras/workspace/rinspace/RinspaceSession.ts', 'extras/loggers/latex_visualizer/parser.ts',
		'extras/loggers/typst_visualizer/parser.ts', 'src/services/SearchService.ts',
		'src/services/DocumentTextEdits.ts'], { cwd:root, maxBuffer: 4*1024*1024 });
	execFileSync('tar', ['-x', '-C', temp], {input:archive});
	for (const released of [true, false]) {
		const source = released ? temp : root;
		const host = join(here, 'host.js');
		const search = join(source, 'src/services/SearchService.ts');
		await build({
			entryPoints:[join(here,'page.js')], outfile:join(temp,'page.js'), bundle:true,
			nodePaths:[join(root,'node_modules')], platform:'browser', define:{RELEASED:String(released)},
			alias:{ 'replay-runtime':join(source,'extras/agents/rinspace/RinspaceAgentRuntime.ts'),
				'replay-tools':join(source,'extras/agents/rinspace/RinspaceAgentTools.ts'),
				'replay-search':search, '@/services/SearchService':search,
				'@/services/DocumentTextEdits':join(source,'src/services/DocumentTextEdits.ts') },
			plugins:[{ name:'isolated-fixture', setup(api) {
				api.onResolve({filter:/^@\/(i18n|logging|services\/(GitService|GitSyncService|CollabService|FileStoreService)|utils\/fileUtils)$/},
					() => ({path:host}));
				api.onResolve({filter:/^(\.\/FileStoreService|\.\.\/utils\/fileUtils)$/},
					info => info.importer === search ? {path:host} : undefined);
			}}],
		});
		const html = join(temp,'index.html');
		writeFileSync(html, '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';script-src \'self\'"><body><script src="page.js"></script>');
		const data = await checkPage(pathToFileURL(html).href, join(temp,released?'old':'new'));
		console.log(JSON.stringify({build:released?base:'workspace',...data}));
		assert.deepEqual(data.serial,[1,1]);
		assert.deepEqual(data.isolated,[1,1]);
		assert.deepEqual(data.shared,[0,1]);
		assert.deepEqual(data.pair,released?[0,1]:data.serial);
		if (!released) {
			assert.equal(data.extra.doubleHits,100);
			assert.deepEqual(data.extra.reversed,{hits:[1,1,1,1],before:2,fresh:1,expired:2});
			assert.equal(data.extra.batch.status,'completed');
			assert.equal(data.extra.batch.count,3);
			assert.ok(data.extra.batch.events.includes('recovered'));
			assert.equal(data.extra.limit.count,10);
			assert.notEqual(data.extra.limit.status,'completed');
			assert.equal(data.extra.limit.writes,0);
		}
		for (const trial of data.trials) {
			assert.equal(trial.count, released?3:4);
			assert.equal(trial.status,released?'aborted':'completed');
			assert.equal(trial.writes,0);
			assert.equal(trial.unsent,0);
			assert.ok(trial.accepted);
			assert.equal(trial.events.includes('delivered'), !released || trial.at===2);
		}
	}
	await build({
		entryPoints:[join(here,'selection.js')], outfile:join(temp,'page.js'), bundle:true,
		platform:'browser', preserveSymlinks:true, define:{'process.env.NODE_ENV':'"production"'},
		loader:{'.svg':'dataurl','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},
	});
	const page = join(temp,'selection.html');
	writeFileSync(page,'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';script-src \'self\';style-src \'self\' \'unsafe-inline\'"><body><script src="page.js"></script>');
	const selection = await checkPage(pathToFileURL(page).href, join(temp,'selection'));
	console.log(JSON.stringify({selection}));
	assert.equal(selection.matched,7);
	const fixture = join(here,'host.js');
	await build({
		entryPoints:[join(here,'recover.js')],outfile:join(temp,'page.js'),bundle:true,
		platform:'browser',nodePaths:[join(root,'node_modules')],alias:{'@':join(root,'src')},
		plugins:[{name:'review-isolation',setup(api){
			api.onResolve({filter:/^@\/(i18n|logging|services\/(GitService|GitSyncService|CollabService)|utils\/fileUtils)$/},
				()=>({path:fixture}));
			api.onResolve({filter:/^\.\/(FileHandlerService|MergeResolutionService|FileConflictPromptService|QuotaService)$|^\.\.\/utils\/fileUtils$/},
				()=>({path:fixture}));
		}}],
	});
	const recovery=await checkPage(pathToFileURL(page).href,join(temp,'recovery'));
	assert.deepEqual(recovery,{reloaded:true,partial:2,undo:5,protected:2,authors:3});
	console.log(JSON.stringify({recovery}));
} finally {
	rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
