import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { connect } from '../core/client.mjs';
import { installMcpLauncher } from '../core/mcp-launcher.mjs';
import { startDaemon } from '../core/daemon.mjs';
import { ROOT, atomicJson, id, run, sleep } from '../core/util.mjs';

const statusTool = { name: 'aiui_status', description: 'Service status', inputSchema: { type: 'object', properties: {} } };
const futureTool = { name: 'aiui_future_echo', description: 'A tool absent from the bridge build', inputSchema: { type: 'object', properties: { text: { type: 'string' }, futureParameter: { type: 'integer', minimum: 10 } }, required: ['text', 'futureParameter'] } };
async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'aiui-mcp-compatible-')), servers = [], clients = [], closers = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    for (const close of closers) await close();
    await fs.rm(home, { recursive: true, force: true });
  });
  return { home, servers, clients, closers };
}
async function service(f, version, { tools = [statusTool], legacy = false, capabilities = { capabilities: [] }, invoke } = {}) {
  const token = id(), requests = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + token) { res.statusCode = 401; return res.end('{}'); }
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, version, pid: process.pid }));
    if (req.url === '/api/tools') {
      if (legacy) { res.statusCode = 404; return res.end('{}'); }
      return res.end(JSON.stringify({ schemaVersion: 1, serviceVersion: version, instructions: 'Use live service tools', tools }));
    }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw); requests.push(request);
    if (await invoke?.(request, req, res)) return;
    const result = request.tool === 'aiui_capabilities_get' ? capabilities : { version, tool: request.tool, args: request.args, jobs: [{ status: 'running' }], clients: [{ name: 'desktop', lastSeen: Date.now() }] };
    res.end(JSON.stringify({ result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); f.servers.push(server);
  const connection = { origin: 'http://127.0.0.1:' + server.address().port, token, pid: process.pid, version, startedAt: new Date().toISOString() };
  await atomicJson(path.join(f.home, 'connection.json'), connection);
  return { server, requests, connection };
}
const approve = async () => ({ action:'accept', content:{decision:'仅允许本次'} });
async function mcp(f, entry = path.join(ROOT, 'mcp/server.mjs'), onElicit) {
  const client = new Client({ name: 'mcp-compatibility-test', version: '1.0.0' }, onElicit ? {capabilities:{elicitation:{form:{}}}} : {});
  if (onElicit) client.setRequestHandler(ElicitRequestSchema, onElicit);
  f.clients.push(client);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...process.env, AIUI_WORKBENCH_HOME: f.home }, stderr: 'pipe' }), { timeout: 10000 });
  return client;
}
async function retainedEntry(f) {
  const retained = path.join(f.home, 'retained app');
  await fs.mkdir(path.join(retained, 'mcp'), { recursive: true });
  await fs.cp(path.join(ROOT, 'core'), path.join(retained, 'core'), { recursive: true });
  await fs.copyFile(path.join(ROOT, 'mcp/server.mjs'), path.join(retained, 'mcp/server.mjs'));
  await fs.symlink(path.join(ROOT, 'node_modules'), path.join(retained, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await atomicJson(path.join(retained, 'package.json'), { version: '0.0.1', type: 'module' });
  return path.join(retained, 'mcp/server.mjs');
}
async function until(check) { for (let i = 0; i < 60; i++) { if (await check()) return; await sleep(50); } throw new Error('Notification did not arrive'); }

test('MCP reuses older, newer and non-semver services even with active jobs and UI', async t => {
  const f = await fixture(t);
  for (const version of ['0.0.1', '99.0.0', 'development-build']) {
    const live = await service(f, version);
    const client = await connect(f.home, { requireCurrentVersion: false, autoStart: false });
    assert.equal(client.connection.version, version);
    assert.equal((await client.call('aiui_status')).version, version);
    assert.equal(live.server.listening, true);
    assert.equal(live.requests.some(request => request.actor === 'version-handover'), false);
  }
});

test('a retained older MCP entry discovers future tools, parameters and restart notifications', async t => {
  const f = await fixture(t), retained = await retainedEntry(f);
  const first = await service(f, '0.2.0');
  const client = await mcp(f, retained);
  assert.equal(client.getServerVersion().version, '0.0.1');
  assert.deepEqual((await client.listTools()).tools, [statusTool]);
  let notices = 0; client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notices++; });
  const second = await service(f, '99.0.0', { tools: [futureTool, statusTool] });
  first.server.closeAllConnections(); await new Promise(resolve => first.server.close(resolve));
  await until(() => notices > 0);
  assert.deepEqual((await client.listTools()).tools, [futureTool, statusTool]);
  const result = await client.callTool({ name: futureTool.name, arguments: { text: 'unchanged request', futureParameter: 27 } });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text).args, { text: 'unchanged request', futureParameter: 27 });
  assert.equal(second.requests.filter(request => request.tool === futureTool.name).length, 1);
  const resource = await client.readResource({ uri: 'aiui://tools' });
  assert.equal(JSON.parse(resource.contents[0].text).serviceVersion, '99.0.0');
  const prompt=await client.getPrompt({name:'develop-aiui',arguments:{request:'Verify this app'}});
  assert.match(prompt.messages[0].content.text,/Use live service tools/);assert.doesNotMatch(prompt.messages[0].content.text,/aiui_workflow_start|aiui_project_files/);
});

test('an older retained MCP entry cold-starts the registered current installation', async t => {
  const f = await fixture(t), retained = await retainedEntry(f);
  await installMcpLauncher(f.home);
  f.closers.push(async () => {
    const connection = JSON.parse(await fs.readFile(path.join(f.home, 'connection.json'), 'utf8'));
    process.kill(connection.pid, 'SIGTERM');
    // Windows forcibly terminates SIGTERM targets without running JS cleanup;
    // a stale connection file is valid and will be rejected by discovery.
    for (let i = 0; i < 60; i++) { try { process.kill(connection.pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; } await sleep(50); }
    throw new Error('Isolated daemon did not stop');
  });
  const client = await mcp(f, retained), resource = await client.readResource({ uri: 'aiui://tools' });
  const expected = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(client.getServerVersion().version, '0.0.1');
  assert.equal(JSON.parse(resource.contents[0].text).serviceVersion, expected);
});

test('a crashed startup owner does not permanently block MCP cold start', async t => {
  const f = await fixture(t); await atomicJson(path.join(f.home, 'startup.lock'), { pid: 1073741823 });
  const client = await connect(f.home, { requireCurrentVersion: false });
  f.closers.push(async () => {
    process.kill(client.connection.pid, 'SIGTERM');
    for (let i = 0; i < 60; i++) { try { process.kill(client.connection.pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; } await sleep(50); }
  });
  assert.ok((await client.catalog()).tools.some(tool => tool.name === 'aiui_tools_list'));
});

test('a retiring daemon cannot remove a replacement service connection', async t => {
  const f = await fixture(t), old = await startDaemon(f.home); let closed = false;
  f.closers.push(() => closed ? undefined : old.close());
  const replacement = await startDaemon(f.home); f.closers.push(() => replacement.close());
  await old.close(); closed = true;
  const saved = JSON.parse(await fs.readFile(path.join(f.home, 'connection.json'), 'utf8'));
  assert.equal(saved.token, replacement.connection.token);
  const client = await connect(f.home, { requireCurrentVersion: false, autoStart: false });
  assert.equal(client.connection.origin, replacement.connection.origin);
});

test('legacy service discovery advertises only service-declared capabilities', async t => {
  const f = await fixture(t);
  await service(f, '0.2.0', { legacy: true, capabilities: { capabilities: [{ tool: 'aiui_projects_list' }] } });
  const client = await mcp(f);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['aiui_capabilities_get', 'aiui_projects_list', 'aiui_status']);
  assert.equal(JSON.parse((await client.readResource({ uri: 'aiui://tools' })).contents[0].text).discovery, 'legacy-capabilities');
});

test('a lost response never replays a write and the next call reconnects', async t => {
  const f = await fixture(t); let writes = 0;
  await service(f, '0.2.0', { invoke: (request, req) => { if (request.tool !== 'write-once') return false; writes++; req.socket.destroy(); return true; } });
  const client = await connect(f.home, { requireCurrentVersion: false });
  await assert.rejects(client.call('write-once', { value: 1 }));
  assert.equal(writes, 1);
  await service(f, '0.4.0');
  assert.equal((await client.call('aiui_status')).version, '0.4.0');
  assert.equal(writes, 1);
});

test('a saved stable configuration survives relocation, spaces, quotes and an empty PATH', async t => {
  if (process.platform === 'win32') return t.skip('POSIX launcher execution');
  const f = await fixture(t), installation = path.join(f.home, "app 中文 ' & $ literal");
  async function install(root, text) {
    await fs.mkdir(path.join(root, 'mcp'), { recursive: true });
    await fs.writeFile(path.join(root, 'mcp/server.mjs'), 'console.log(' + JSON.stringify(text) + ')');
    return (await installMcpLauncher(f.home, { root })).mcpServers['aiui-workbench'];
  }
  const saved = await install(installation, 'first');
  const invoke = () => run(saved.command, saved.args, { env: { ...process.env, ...saved.env, PATH: '' } });
  assert.equal((await invoke()).output.trim(), 'first');
  await fs.rm(installation, { recursive: true });
  await install(path.join(f.home, 'new release'), 'upgraded');
  const result = await invoke(); assert.equal(result.code, 0); assert.equal(result.output.trim(), 'upgraded');
});

test('Windows launcher uses a fixed system runtime and discovers the current installation', async t => {
  const f = await fixture(t), config = (await installMcpLauncher(f.home, { platform: 'win32' })).mcpServers['aiui-workbench'];
  assert.match(config.command, /WindowsPowerShell.*powershell\.exe$/);
  assert.match(config.args.at(-1), /installation\.json/);
  assert.ok(!config.args.includes('-ExecutionPolicy'));
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, '1');
});

test('an older launcher registration never replaces a valid newer installation',async t=>{
  const f=await fixture(t);await installMcpLauncher(f.home);
  const file=path.join(f.home,'mcp/installation.json'),previous=JSON.parse(await fs.readFile(file,'utf8'));previous.version='99.0.0';await atomicJson(file,previous);
  await installMcpLauncher(f.home,{root:path.join(f.home,'obsolete-root')});assert.equal(JSON.parse(await fs.readFile(file,'utf8')).version,'99.0.0');assert.equal(JSON.parse(await fs.readFile(file,'utf8')).root,previous.root);
});

for (const runtime of ['Node', 'Electron']) test(`Windows saved launcher exchanges UTF-8 MCP and follows relocation using ${runtime}`, async t => {
  if (process.platform !== 'win32') return t.skip('Windows native stdio transport');
  const f = await fixture(t);
  f.home = path.join(f.home, '用户数据 中文 & spaces'); await fs.mkdir(f.home);
  await service(f, '99.0.0', { tools: [futureTool] });
  const executable = runtime === 'Electron' ? (await import('electron')).default : process.execPath;
  if (runtime === 'Electron') {
    const direct = new Client({ name: 'direct-electron-transport', version: '1.0.0' }); f.clients.push(direct);
    const transport = new StdioClientTransport({ command: executable, args: [path.join(ROOT, 'mcp/server.mjs')], env: { ...process.env, AIUI_WORKBENCH_HOME: f.home, ELECTRON_RUN_AS_NODE: '1' }, stderr: 'pipe' });
    transport.stderr.on('data', chunk => console.error('DIRECT ELECTRON STDERR', chunk.toString()));
    await direct.connect(transport, { timeout: 10000 }); assert.deepEqual((await direct.listTools()).tools, [futureTool]); await direct.close();
    console.log('Direct Electron MCP transport passed');
  }
  const saved = (await installMcpLauncher(f.home, { executable })).mcpServers['aiui-workbench'];
  async function invoke(stderr) {
    const client = new Client({ name: 'windows-stable-launcher-test', version: '1.0.0' }); f.clients.push(client);
    const transport = new StdioClientTransport({ ...saved, env: { ...process.env, ...saved.env, PATH: '' }, stderr });
    if (stderr === 'pipe') transport.stderr.on('data', chunk => console.error('LAUNCHER STDERR', chunk.toString()));
    await client.connect(transport, { timeout: 15000 });
    assert.deepEqual((await client.listTools()).tools, [futureTool]);
    const text = '中文照片问题 & literal $ text 🌱'.repeat(1000);
    const result = await client.callTool({ name: futureTool.name, arguments: { text, futureParameter: 27 } });
    assert.equal(JSON.parse(result.content[0].text).args.text, text);
    const version = client.getServerVersion().version; await client.close(); return version;
  }
  for (const stderr of ['pipe', 'inherit']) assert.notEqual(await invoke(stderr), '0.0.1');
  const relocated = await retainedEntry(f);
  await installMcpLauncher(f.home, { root: path.dirname(path.dirname(relocated)), executable });
  for (const stderr of ['pipe', 'inherit']) assert.equal(await invoke(stderr), '0.0.1');
});

test('real service discovery stays authenticated and validates arguments at the service', async t => {
  const f = await fixture(t), daemon = await startDaemon(f.home); f.closers.push(() => daemon.close());
  assert.equal((await fetch(daemon.connection.origin + '/api/tools')).status, 401);
  const response = await fetch(daemon.connection.origin + '/api/tools', { headers: { Authorization: 'Bearer ' + daemon.connection.token } });
  const catalog = await response.json(); assert.ok(catalog.tools.some(tool => tool.name === 'aiui_tools_list'));
  const client = await mcp(f);
  assert.deepEqual((await client.listTools()).tools, catalog.tools);
  const oldBridge = await connect(f.home);
  await assert.rejects(oldBridge.call('aiui_service_log_clear',{userConfirmation:'mcp-form'},'MCP'),/重新连接/);
  const result = await client.callTool({ name: 'aiui_record_start', arguments: { source: 'invalid-source' } });
  assert.equal(result.isError, true);
  assert.equal(daemon.service.recordings.status().recordings.length, 0);
});

test('MCP learns verified local lessons and injects bounded, project-scoped hints on later workflows', async t => {
  const f = await fixture(t), daemon = await startDaemon(f.home);
  f.closers.push(() => daemon.close());
  daemon.service.skillHome = path.join(f.home, 'skill-profile');
  daemon.service.skillOptions = { globalRoots: [] };
  const create = name => daemon.service.projects.create({ directory: path.join(f.home, name), name }, daemon.service.knowledge);
  const first = await create('project-one'), second = await create('project-two');
  const client = await mcp(f, undefined, approve);
  const invoke = (name, args) => client.callTool({ name, arguments: args });
  async function call(name, args) {
    const response = await invoke(name, args);
    assert.ok(!response.isError, JSON.stringify(response.content));
    return JSON.parse(response.content.find(item => item.type === 'text').text);
  }
  const tool = 'aiui_local_lessons';
  assert.ok((await client.listTools()).tools.some(item => item.name === tool));
  const example = trigger => ({ trigger, guidance: 'Measure the input queue before tuning.', keywords: ['frame', 'input'], source: 'reproduced', evidence: 'Verified with a fixed replay.' });
  const save = (lesson, projectId) => call(tool, { action: 'save', projectId, lesson });
  const { item: scoped } = await save(example('Project-only frame stall'), first.id);
  await Promise.all([save(example('Frame timing')), save(example('Input lag')), save(example('Frame queue'))]);
  const global = await call(tool, { query: 'frame', limit: 2 });
  assert.equal(global.items.length, 2);
  assert.equal(global.nextOffset, 2);
  assert.equal((await call(tool, { query: 'frame', offset: global.nextOffset })).items.length, 1);
  assert.equal((await call(tool, { projectId: second.id, lessonId: scoped.id })).items.length, 0);
  const revised = await save({ ...example(scoped.trigger), guidance: 'Keep the same hardware cadence during replay.' }, first.id);
  assert.equal(revised.item.id, scoped.id);
  assert.equal((await call(tool, { projectId: first.id, lessonId: scoped.id })).items[0].guidance, revised.item.guidance);

  const flow = await call('aiui_workflow_start', { projectId: first.id, request: 'Investigate a frame stall in input', target: 'package' });
  const hints = flow.context.localLessons;
  assert.equal(hints.length, 2);
  assert.equal(hints[0].id, scoped.id);
  assert.ok(hints.every(item => !('evidence' in item)));
  assert.equal((await call('aiui_context_get', { projectId: first.id, lessonQuery: 'camera' })).localLessons, undefined);
  assert.ok((await call('aiui_context_get', { projectId: second.id, lessonQuery: 'frame' })).localLessons.every(item => item.projectId === null));
  assert.ok(!JSON.stringify(await call('aiui_status', {})).includes(scoped.trigger));
  const generalContext = await call('aiui_context_get', { projectId: first.id });
  assert.ok(generalContext.officialSkills.some(item => item.name === 'aiui-optimize' && item.revision && !('content' in item)));
  for (const lessonPath of ['references/asset-optimization.md', 'references/optimization.md', 'references/project-lessons.md']) {
    const result = await call('aiui_skill_read', { path: lessonPath });
    assert.ok(result.content.length > 0 && result.content.length < 2200);
    assert.ok(!JSON.stringify(generalContext).includes(result.content.slice(0, 60)));
    assert.ok(!result.content.includes(scoped.trigger));
  }
  const crossScope = await invoke(tool, { action: 'forget', projectId: second.id, lessonId: scoped.id });
  assert.equal(crossScope.isError, true);
  assert.equal((await call(tool, { action: 'forget', projectId: first.id, lessonId: scoped.id })).forgotten, scoped.id);
  assert.deepEqual((await call(tool, { projectId: first.id, lessonId: scoped.id })).items, []);
  const stored = JSON.parse(await fs.readFile(path.join(f.home, 'local-lessons.json'), 'utf8'));
  assert.equal(stored.length, 3);
  assert.ok(stored.every(item => item.projectId === null));
  assert.ok(!daemon.service.diagnostics.items.some(item => item.tool === tool));
});

test('a failed workflow proposes one project lesson only after a matching successful retest', async t => {
  const f = await fixture(t), daemon = await startDaemon(f.home);
  f.closers.push(() => daemon.close());
  const workbench = daemon.service;
  workbench.skillHome = path.join(f.home, 'skill-profile');
  workbench.skillOptions = { globalRoots:[] };
  const create = name => workbench.projects.create({ directory:path.join(f.home, name), name }, workbench.knowledge);
  const project = await create('Recovery fixture'), other = await create('Other project');
  const client = await mcp(f, undefined, approve);
  async function call(name, args) {
    const response = await client.callTool({ name, arguments:args });
    return { response, data:JSON.parse(response.content.find(block => block.type === 'text').text) };
  }
  const started = await call('aiui_workflow_start', { request:'Verify the input queue', projectId:project.id, target:'package' });
  const workflowId = started.data.workflow.id;
  let repaired = false;
  workbench.automation.test = async (args, _actor, metadata) => workbench.jobs.start('preview-test', args.projectId, async () => {
    if (!repaired) throw new Error('Input queue assertion failed');
    return { passed:true, assertionsEvaluated:1, revision:project.revision, toolchainId:project.toolchainId };
  }, metadata);
  workbench.automation.build = async args => workbench.jobs.start('build', args.projectId, async () => ({
    check:{ passed:true }, artifact:{ sha256:'a'.repeat(64) },
  }));
  const steps = [{ action:'tap', expect:{ logContains:'input queue restored' } }];
  const failure = await call('aiui_workflow_continue', { workflowId, steps });
  assert.equal(failure.response.isError, true);
  assert.equal(failure.data.status, 'failed');
  const diagnosticId = failure.data.diagnosticId;
  assert.ok(diagnosticId);
  const lesson = { trigger:'Input queue stall', guidance:'Coalesce duplicate input before rendering.',
    keywords:['input queue'], source:'reproduced', evidence:'The input queue assertion passed on the second preview.' };
  const recovery = { workflowId, diagnosticId };
  const write = projectId => call('aiui_local_lessons', { action:'save', projectId, lesson, recovery });
  assert.equal((await write(project.id)).response.isError, true);
  assert.equal((await call('aiui_workflow_get', { workflowId })).data.lessonOpportunity, undefined);

  repaired = true;
  const successful = await call('aiui_workflow_continue', { workflowId, steps });
  assert.equal(successful.data.status, 'succeeded');
  assert.equal(successful.data.result.lessonOpportunity.diagnosticId, diagnosticId);
  assert.equal(successful.data.result.lessonOpportunity.verification, 'simulator-assertions-passed');
  assert.equal((await write(other.id)).response.isError, true);
  assert.equal((await write(undefined)).response.isError, true);
  const saved = (await write(project.id)).data.item;
  assert.equal(saved.author, 'ai');
  assert.equal(saved.verifiedBy.workflowId, workflowId);
  assert.equal((await write(project.id)).data.item.id, saved.id);
  assert.equal((await call('aiui_workflow_get', { workflowId })).data.lessonOpportunity, undefined);
  const projectSearch = id => call('aiui_local_lessons', { scope:'project', projectId:id });
  assert.equal((await projectSearch(project.id)).data.items.length, 1);
  assert.equal((await projectSearch(other.id)).data.items.length, 0);
  assert.equal((await call('aiui_local_lessons', { scope:'global' })).data.items.length, 0);
  const later = (await call('aiui_context_get', { projectId:project.id, lessonQuery:'input queue' })).data;
  assert.equal(later.localLessons[0].id, saved.id);
  assert.equal(later.localLessons[0].verifiedBy, undefined);
  await call('aiui_local_lessons', { action:'forget', projectId:project.id, lessonId:saved.id });
  assert.equal((await write(project.id)).response.isError, true);
  assert.equal((await projectSearch(project.id)).data.items.length, 0);
});

test('ADB refusal and asynchronous device failures reach MCP with actionable phone debugging recovery', async t => {
  const f = await fixture(t), daemon = await startDaemon(f.home);
  f.closers.push(() => daemon.close());
  const serial = 'test-glasses';
  let enabled = false;
  const properties = () => '[ro.product.brand]: [Rokid]\n[persist.vendor.adb]: [' + enabled + ']\n';
  daemon.service.adb.execute = async () => ({ code: 0, output: properties() });
  daemon.service.adb.capture = async args => args.at(-1) === 'getprop'
    ? { code: 0, stdout: Buffer.from(properties()), stderr: '' }
    : args[0] === 'devices'
    ? { code: 0, stdout: Buffer.from(serial + ' device\n'), stderr: '' }
    : { code: 1, stdout: Buffer.alloc(0), stderr: 'error: closed' };
  daemon.service.cli = async () => ({ code: 1, output: 'Permission denied' });
  const client = await mcp(f);
  const failed = await client.callTool({ name: 'aiui_glasses_screenshot', arguments: { serial } });
  assert.equal(failed.isError, true);
  const failure = JSON.parse(failed.content.find(item => item.type === 'text').text);
  assert.equal(failure.deviceDiagnostic.state, 'rokid-adb-disabled');
  assert.equal(failure.deviceDiagnostic.phoneAdbSwitch, 'off');
  assert.equal(failure.recovery.owner, 'user');
  assert.match(failure.recovery.steps.join(' '), /Rokid AI.*眼镜 ADB 调试/);
  assert.equal(failure.sharedDiagnostics.items.find(item => item.id === failure.diagnosticId).recovery.code, 'rokid-adb-disabled');
  const control = await client.callTool({ name: 'aiui_glasses_control', arguments: { serial, action: 'home' } });
  assert.equal(control.isError, true);
  assert.equal(JSON.parse(control.content.find(item => item.type === 'text').text).deviceDiagnostic.phoneAdbSwitch, 'off');

  enabled = true;
  const project = await daemon.service.projects.create({ directory: path.join(f.home, 'project'), name: 'ADB recovery test' }, daemon.service.knowledge);
  const started = JSON.parse((await client.callTool({ name: 'aiui_device_deploy', arguments: { serial, projectId: project.id } })).content.find(item => item.type === 'text').text);
  assert.ok(started.id);
  const result = await client.callTool({ name: 'aiui_job_wait', arguments: { jobId: started.id, waitMs: 5000 } });
  assert.equal(result.isError, true);
  const job = JSON.parse(result.content.find(item => item.type === 'text').text);
  assert.equal(job.status, 'failed');
  assert.equal(job.deviceDiagnostic.state, 'restricted');
  assert.equal(job.recovery.owner, 'user');
  assert.equal(job.recovery.recheck.tool, 'aiui_environment_check');
  assert.match(job.error, /眼镜 ADB 调试/);
  const diagnostic = daemon.service.diagnostics.get({ diagnosticId: job.diagnosticId }).items[0];
  assert.equal(diagnostic.recovery.code, 'adb-restricted');
  assert.equal(diagnostic.deviceDiagnostic.phoneAdbSwitch, 'on');
});

test('MCP connection guidance and QR pairing return native images with localized steps and cancellable sessions', async t => {
  const f = await fixture(t), daemon = await startDaemon(f.home);
  f.closers.push(() => daemon.close());
  daemon.service.environmentCheck = async () => ({ devices: [] });
  daemon.service.wirelessHelper.interfaces = () => [{ address: '127.0.0.1' }];
  const client = await mcp(f);
  const guidance = await client.callTool({ name: 'aiui_connection_guide', arguments: { step: 'install', locale: 'en', shareHelper: true } });
  assert.equal(guidance.isError, undefined);
  const images = guidance.content.filter(item => item.type === 'image');
  assert.equal(images.length, 2);
  assert.equal(images[0].mimeType, 'image/gif');
  assert.equal(Buffer.from(images[0].data, 'base64').subarray(0, 3).toString(), 'GIF');
  assert.equal(images[1].mimeType, 'image/png');
  assert.equal(Buffer.from(images[1].data, 'base64').subarray(1, 4).toString(), 'PNG');
  const text = guidance.content.find(item => item.type === 'text').text;
  assert.doesNotMatch(text, /[\u3400-\u9fff]|data:image|base64/);
  const meta = JSON.parse(text);
  assert.equal(meta.connected, false); assert.equal(meta.images.length, 2);
  const html = await (await fetch(meta.helper.urls[0], { headers: { 'Accept-Language': 'zh-CN' } })).text();
  assert.match(html, /lang="en"/);
  const qr = await client.callTool({ name: 'aiui_adb_pair_qr', arguments: { action: 'start' } });
  assert.equal(qr.content[0].type, 'image');
  const session = JSON.parse(qr.content.find(item => item.type === 'text').text);
  assert.equal(session.stage, 'waiting'); assert.equal(session.qrDataUrl, undefined);
  const cancelled = await client.callTool({ name: 'aiui_adb_pair_qr', arguments: { action: 'cancel', id: session.id } });
  assert.equal(JSON.parse(cancelled.content.find(item => item.type === 'text').text).stage, 'cancelled');
  assert.equal(daemon.service.wirelessQr.sessions.size, 0);
});


test('destructive MCP calls require a fresh, explicit form response for the displayed target', async t => {
  const f = await fixture(t), name = 'aiui_glasses_app_action';
  const live = await service(f, '1.0.0', {tools:[{...statusTool, name}]});
  const args = {serial:'qa-device', packageName:'qa.example', confirmPackage:'qa.example', action:'clear'};
  const call = (client, extra = {}) => client.callTool({name, arguments:{...args,...extra}});
  const unsupported = await call(await mcp(f), {userConfirmation:'mcp-form',confirm:true});
  assert.equal(unsupported.isError, true);
  assert.equal(JSON.parse(unsupported.content[0].text).status, 'confirmation_required');
  const prompts = [];
  let reply;
  const client = await mcp(f, undefined, ({params}) => { prompts.push(params); return reply; });
  for (reply of [{action:'decline'}, {action:'cancel'}, {action:'accept',content:{decision:'取消'}}, {action:'accept',content:{}}]) {
    const blocked = await call(client);
    assert.equal(blocked.isError, true);
    assert.equal(JSON.parse(blocked.content[0].text).executed, false);
  }
  assert.equal(live.requests.length, 0);
  assert.equal(prompts.length, 4);
  assert.match(prompts[0].message, /清空应用数据.*qa-device.*qa.example.*本地存档/s);
  assert.deepEqual(prompts[0].requestedSchema.properties.decision.enum, ['取消','仅允许本次']);
  reply = await approve();
  assert.ok(!(await call(client)).isError);
  assert.equal(live.requests[0].userConfirmation,'mcp-form');
  reply = {action:'cancel'};
  assert.equal((await call(client)).isError, true);
  assert.equal((await call(client,{serial:'abc\nxyz'})).isError, true);
  assert.ok(!(await call(client,{action:'launch'})).isError);
  assert.equal(prompts.length, 6);
  assert.equal(live.requests.length, 2);
  assert.equal(live.requests[1].userConfirmation, undefined);
});

test('a changed daemon invalidates pending MCP consent', async t => {
  const f = await fixture(t), name='aiui_service_log_clear', options={tools:[{...statusTool,name}]};
  const first = await service(f,'1.0.0',options);
  let second;
  const client = await mcp(f,undefined,async () => { second = await service(f,'2.0.0',options); return approve(); });
  assert.equal((await client.callTool({name,arguments:{}})).isError,true);
  assert.equal(first.requests.length + second.requests.length,0);
});
