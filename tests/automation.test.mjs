import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { Workbench } from '../core/service.mjs';
import { Jobs } from '../core/jobs.mjs';
import { previewTestSchema } from '../core/automation-contract.mjs';
import { TOOL_DEFINITIONS } from '../core/tool-definitions.mjs';
import { CAPABILITIES } from '../core/capabilities.mjs';
import { zipSync } from 'fflate';
import { aixSize, inventoryAix } from '../core/aix-audit.mjs';
import { sha } from '../core/util.mjs';
import en from '../shared/locales/en.json' with { type: 'json' };

async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'aiui-automation-'));
  const projectPath=path.join(directory,'project'); await fs.mkdir(projectPath);
  await fs.writeFile(path.join(projectPath,'app.json'),JSON.stringify({name:'Automation fixture',version:'1.0.0',engine:'>=0.18.0',pages:['index'],permissions:[]}));
  await fs.writeFile(path.join(projectPath,'index.ink'),'<script def>{}</script><script setup>export default {}</script><page><text>Test</text></page>');
  const service=await new Workbench(path.join(directory,'home')).init();
  const project=await service.projects.import(projectPath);
  t.after(async()=>{await service.close();await fs.rm(directory,{recursive:true,force:true});});
  return {service,project};
}

test('AIX audit measures real archive bytes, evidence, and duplicate contents without changing an artifact', async t => {
  const {service,project} = await fixture(t);
  const file = path.join(service.home, 'preview.aix');
  const copy = Buffer.from('same bytes');
  const archive = zipSync({ 'assets/one.png':copy, 'assets/two.png':copy,
    'logs/repro.log':Buffer.from('trace'), 'docs/NOTICE.md':Buffer.from('licenses'), '../unsafe.txt':Buffer.from('unsafe') });
  await fs.writeFile(file, archive);
  const result = await service.call('aiui_aix_audit', { file, top:1 }, 'MCP');
  assert.equal(result.bytes, archive.length);
  assert.equal(result.sha256, sha(archive));
  assert.equal(result.sizeStatus, 'within_recommended');
  assert.equal(result.largestEntries.length, 1);
  assert.equal(result.suspiciousEntryCount, 1);
  assert.equal(result.duplicateGroupCount, 1);
  assert.equal(result.unsafeNameCount, 1);
  assert.equal(result.compressedBytes + result.archiveOverheadBytes, archive.length);
  const report = JSON.parse(await fs.readFile(result.reportPath, 'utf8'));
  assert.deepEqual(report.duplicateGroups[0].paths, ['assets/one.png','assets/two.png']);
  assert.deepEqual(await fs.readFile(file), Buffer.from(archive));
  assert.equal(aixSize(1024*1024).sizeStatus, 'within_recommended');
  assert.equal(aixSize(2*1024*1024).sizeStatus, 'within_limit_above_recommended');
  assert.equal(aixSize(2*1024*1024+1).sizeStatus, 'over_required_limit');
  assert.throws(() => inventoryAix(Buffer.from('invalid archive')));
  await assert.rejects(service.call('aiui_aix_audit', { projectId:project.id, file }), /请选择一个/);
});

test('device deploy can reuse the current byte-identical AIX and refuses a changed artifact', async t => {
  const {service,project} = await fixture(t);
  const built = await service.call('aiui_project_build', { projectId:project.id, waitMs:10000 });
  assert.equal(built.status, 'succeeded', built.error);
  const { artifact } = built.result;
  assert.ok(artifact.agentId);
  const audit = await service.call('aiui_aix_audit', { projectId:project.id });
  assert.equal(audit.stale, false);
  assert.equal(audit.sha256, artifact.sha256);
  const commands = [];
  service.cli = async args => {
    commands.push(args);
    assert.equal(sha(await fs.readFile(args[1])), artifact.sha256);
    return { code:0, output:'Device install receipt' };
  };
  service.jobs.onFailure = undefined;
  const deploy = async () => {
    const job = await service.call('aiui_device_deploy', { projectId:project.id, serial:'fixture-device', artifactSha256:artifact.sha256 });
    return service.jobs.wait(job.id, 10000);
  };
  const installed = await deploy();
  assert.equal(installed.status, 'succeeded', installed.error);
  assert.equal(installed.result.artifactSha256, artifact.sha256);
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].slice(2), ['--serial','fixture-device']);
  await fs.appendFile(artifact.path, 'modified');
  assert.equal((await deploy()).status, 'failed');
  assert.equal(commands.length, 1);
});

test('official section reads retain versioned source links and stop at the next heading', async t => {
  const {service} = await fixture(t);
  const chapter = await service.call('aiui_docs_read', {
    path:'https://open.rokid.com/aiui/cloud/overview?lang=zh-CN#集成方式',
    section:true,
  });
  assert.match(chapter.content, /^## 集成方式/);
  assert.doesNotMatch(chapter.content, /## 安装 npm 包/);
  assert.match(chapter.source, new RegExp(chapter.revision));
});

test('simulation validates action-specific arguments before dispatch and publishes a compact input schema',()=>{
  const parsed=previewTestSchema.parse({projectId:'p',steps:[{action:'swipe'},{action:'tap'}]});
  assert.equal(parsed.steps[0].parameters.direction,'forward');assert.equal(parsed.steps[1].settleMs,200);
  for(const step of [{action:'scenario'},{action:'pose_stream'},{action:'pose',parameters:{pitch:95}},{action:'tap',parameters:{typo:true}},{action:'swipe',parameters:{repeats:50,intervalMs:500}}]) assert.equal(previewTestSchema.safeParse({projectId:'p',steps:[step]}).success,false,JSON.stringify(step));
  const definition=TOOL_DEFINITIONS.find(([name])=>name==='aiui_preview_test');
  const schema=z.toJSONSchema(z.object(definition[2]),{io:'input'});
  assert.deepEqual(schema.required,['projectId']);
  assert.ok(JSON.stringify(schema).length<9000,'AI discovery should not repeat a large schema for each action');
});

test('longpress is discoverable and bounds the real Enter hold duration',()=>{
  const parse=parameters=>previewTestSchema.parse({projectId:'p',steps:[{action:'longpress',parameters}]}).steps[0].parameters;
  assert.deepEqual(parse({}),{durationMs:1500});
  for(const durationMs of [500,1100,5000])assert.deepEqual(parse({durationMs}),{durationMs});
  for(const parameters of [{durationMs:499},{durationMs:5001},{durationMs:1000.5},{durationMs:'1500'},{typo:true}])assert.throws(()=>parse(parameters));
  const definition=TOOL_DEFINITIONS.find(([name])=>name==='aiui_preview_action');
  assert.equal(z.object(definition[2]).parse({sessionId:'s',action:'longpress'}).action,'longpress');
});

test('IMU actions validate raw channels and ordered replay times before dispatch', async t => {
  const {service,project}=await fixture(t), preview=service.previews.open(project.id,'http://127.0.0.1:1');
  const session=service.previews.get(preview.id);
  const set={action:'imu_set',parameters:{accel:[1,9.81,-2],gyro:null,orientation:[0,0,0,1]}};
  const replay={action:'imu_replay',parameters:{frames:[{atMs:0,gyro:[0,0,1]},{atMs:20,accel:[0,9.81,0]}]}};
  const invalid=[{action:'imu_set',parameters:{orientation:[0,0,0,0]}},
    {action:'imu_replay',parameters:{frames:[{atMs:20,accel:[0,9.81,0]},{atMs:20,gyro:[0,0,0]}]}},
    {action:'imu_replay',parameters:{frames:[{atMs:120001,gyro:[0,0,0]}]}},
    {action:'imu_replay',parameters:{frames:[{atMs:0}]}}];
  for(const step of invalid){
    assert.equal(previewTestSchema.safeParse({projectId:project.id,steps:[step]}).success,false);
    await assert.rejects(service.call('aiui_preview_action',{sessionId:session.id,...step}));
  }
  assert.equal(session.queue.length,0);
  assert.deepEqual(previewTestSchema.parse({projectId:project.id,steps:[set,replay]}).steps.map(s=>s.parameters),[set.parameters,replay.parameters]);
});

test('direct longpress rejects invalid parameters before enqueueing any input',async t=>{
  const {service,project}=await fixture(t),preview=service.previews.open(project.id,'http://127.0.0.1:1');
  for(const parameters of [{durationMs:0},{durationMs:6000},{durationMs:'1500'},{typo:true}])await assert.rejects(service.call('aiui_preview_action',{sessionId:preview.id,action:'longpress',parameters}));
  const session=service.previews.get(preview.id);
  assert.equal(session.queue.length,0);assert.equal(session.pending.size,0);
  const pending=service.call('aiui_preview_action',{sessionId:preview.id,action:'longpress'});
  const command=session.queue[0];assert.deepEqual(command.args,{durationMs:1500});
  service.previews.acknowledge(session,{id:command.id,result:{simulated:true}});
  assert.deepEqual(await pending,{simulated:true});
});

test('one wait returns the same job and preserves structured failure diagnostics',async()=>{
  const jobs=new Jobs(()=>{});let finish,runs=0;
  const job=jobs.start('fixture',null,async()=>{runs++;await new Promise(resolve=>{finish=resolve;});throw Object.assign(new Error('check failed'),{result:{diagnostics:['actual failure']}});});
  assert.equal((await jobs.wait(job.id,0)).status,'running');finish();
  const result=await jobs.wait(job.id,1000);assert.equal(result.status,'failed');assert.deepEqual(result.result.diagnostics,['actual failure']);assert.equal(runs,1);
  assert.equal((await jobs.wait(job.id,0)).id,job.id);await jobs.close();
});

test('failed official checks return diagnostics without attempting to pack',async t=>{
  const {service,project}=await fixture(t),calls=[];
  service.cli=async args=>{calls.push(args[0]);return{code:1,output:JSON.stringify({diagnostics:[{code:'AIX011',message:'invalid fixture'}]})};};
  const job=await service.call('aiui_project_build',{projectId:project.id});
  assert.equal(job.status,'failed');assert.deepEqual(calls,['check']);assert.equal(job.result.uploaded,false);assert.equal(job.result.check.diagnostics.diagnostics[0].code,'AIX011');
});

test('source changes while packing invalidate the combined result',async t=>{
  const {service,project}=await fixture(t);
  service.cli=async args=>{if(args[0]==='pack'){await fs.writeFile(args.at(-1),'fixture archive');await fs.appendFile(path.join(project.agentPath,'index.ink'),'\n<!-- concurrent edit -->');}return{code:0,output:'{"diagnostics":[]}'};};
  const job=await service.call('aiui_project_build',{projectId:project.id});
  assert.equal(job.status,'failed');assert.equal(job.result.stale,true);assert.equal(job.result.uploaded,false);assert.equal(project.platform.status,'unlinked');
});

test('bundle revision describes the actual bytes even before the file watcher refreshes metadata',async t=>{
  const {service,project}=await fixture(t),old=project.revision;
  await fs.appendFile(path.join(project.agentPath,'index.ink'),'\n<!-- immediately edited -->');
  const bundle=await service.projects.bundle(project.id);
  assert.notEqual(bundle.project.revision,old);assert.equal(project.revision,old);
});

test('cancelling a preview command removes its queue and pending listener',async t=>{
  const {service,project}=await fixture(t),preview=service.previews.open(project.id,'http://127.0.0.1:1'),controller=new AbortController();
  const pending=service.previews.action(preview.id,'tap',{}, {signal:controller.signal});controller.abort();
  await assert.rejects(pending);const session=service.previews.get(preview.id);assert.equal(session.pending.size,0);assert.equal(session.queue.length,0);
});

test('a new AI request waits for a fresh ready report instead of reusing an unmounted runtime state',async t=>{
  const {service,project}=await fixture(t),preview=service.previews.open(project.id,'http://127.0.0.1:1'),s=service.previews.get(preview.id);
  service.previews.update(s,{status:'ready',revision:project.revision,state:{running:true,runId:'previous'}});s.readyAt=Date.now()-100;
  service.previews.open(project.id,'http://127.0.0.1:1',{requestedBy:'MCP'});service.clients.set('desktop',{name:'desktop',lastSeen:Date.now()});
  const controller=new AbortController();t.after(()=>controller.abort());
  for(const previousStatus of ['ready','failed']){
    s.status=previousStatus;s.failedAt=Date.now()-100;s.readyAt=Date.now()-100;
    service.previews.open(project.id,'http://127.0.0.1:1',{requestedBy:'MCP'});
    const ready=service.automation.ready(s.id,project.revision,{signal:controller.signal,progress:()=>{}});
    const timer=setTimeout(()=>service.previews.update(s,{status:'ready',revision:project.revision,state:{running:true,runId:'newly-mounted-'+previousStatus}}),25);t.after(()=>clearTimeout(timer));
    assert.equal((await ready).state.runId,'newly-mounted-'+previousStatus);
  }
});

test('incremental logs paginate with stable cursors, filters and explicit retention gaps',async t=>{
  const {service,project}=await fixture(t),preview=service.previews.open(project.id,'http://127.0.0.1:1'),s=service.previews.get(preview.id);
  for(let i=0;i<505;i++)service.previews.log(s,i%2?'error':'info','message '+i,s.logGeneration,undefined,{runId:'actual-run'});
  const first=await service.call('aiui_preview_logs',{sessionId:s.id,afterSequence:0,limit:2,level:'error',runId:'actual-run'});
  assert.equal(first.truncated,true);assert.deepEqual(first.logs.map(l=>l.sequence),[6,8]);assert.equal(first.nextSequence,8);
  const next=await service.call('aiui_preview_logs',{sessionId:s.id,afterSequence:first.nextSequence,limit:2,contains:'message 10'});
  assert.ok(next.logs.every(log=>log.sequence>8));
  const end=await service.call('aiui_preview_logs',{sessionId:s.id,afterSequence:505});assert.deepEqual(end.logs,[]);assert.equal(end.nextSequence,505);
});

test('capability cards have complete English titles and descriptions and honest upload status',()=>{
  for(const capability of CAPABILITIES){assert.ok(en[capability.title],capability.title);assert.ok(en[capability.description],capability.description);}
  for(const capability of CAPABILITIES)for(const tool of [capability.tool,...(capability.relatedTools||[])])assert.ok(TOOL_DEFINITIONS.some(([name])=>name===tool),tool);
  assert.equal(CAPABILITIES.find(c=>c.id==='platform').status,'available');
});
