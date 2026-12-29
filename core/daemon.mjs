import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { operationPrompt } from './operation-confirmation.mjs';
import { Workbench } from './service.mjs';
import { APP_VERSION } from './version.mjs';
import { ROOT, homePath, atomicJson, readJson, id, inside, redact } from './util.mjs';

const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css', '.wasm':'application/wasm', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.mp3':'audio/mpeg' };
async function body(req) { let size = 0, parts = []; for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024 * 1024) throw new Error('请求超出大小限制'); parts.push(chunk); } return parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {}; }
const send = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify(data)); };
export async function startDaemon(home = homePath()) {
  const service = await new Workbench(home).init(), token = id() + id();
  const server = http.createServer(async (req,res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Referrer-Policy','no-referrer');
    try {
      const sdkAsset = url.pathname.match(/^\/sdk\/([^/]+)\/(.+)$/);
      if (sdkAsset) {
        if (!['GET','HEAD'].includes(req.method)) return send(res,{error:'Method not allowed'},405);
        const file = await inside(service.sdk.packagePath(sdkAsset[1], 'ink'), decodeURIComponent(sdkAsset[2]));
        res.writeHead(200, { 'Content-Type':types[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'public, max-age=31536000, immutable' });
        return res.end(req.method === 'HEAD' ? undefined : await fs.readFile(file));
      }
      if (url.pathname.startsWith('/runtime/')) {
        if (!['GET','HEAD'].includes(req.method)) return send(res,{error:'Method not allowed'},405);
        const file = await inside(path.join(ROOT,'dist'),decodeURIComponent(url.pathname.slice('/runtime/'.length)));
        res.writeHead(200, { 'Content-Type':types[path.extname(file)] || 'application/octet-stream', 'Cache-Control':path.extname(file)==='.html'?'no-store':'public, max-age=3600', 'Content-Security-Policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:" });
        return res.end(await fs.readFile(file));
      }
      const recording=url.pathname.match(/^\/session\/([a-f0-9-]+)\/recording\/([a-f0-9-]+)$/);
      const mirror=url.pathname.match(/^\/mirror\/([a-f0-9-]+)\/(stream|state|input)$/);
      if(mirror){
        if(req.headers.origin&&req.headers.origin!==service.origin)return send(res,{error:'Invalid origin'},403);
        const session=service.mirroring.embedded.authorize(mirror[1],req.headers['x-mirror-key']);
        if(mirror[2]==='stream'&&req.method==='GET')return service.mirroring.embedded.attach(session,req,res);
        if(mirror[2]==='state'&&req.method==='GET')return send(res,service.mirroring.embedded.public(session));
        if(mirror[2]==='input'&&req.method==='POST')return send(res,service.mirroring.embedded.input(session,await body(req)));
        return send(res,{error:'Method not allowed'},405);
      }
      if(recording){if(req.method!=='POST')return send(res,{error:'Method not allowed'},405);const session=service.previews.authorize(recording[1],req.headers['x-preview-key']);return send(res,{result:await service.recordings.receive(session,recording[2],req)});}
      const ai=url.pathname.match(/^\/session\/([a-f0-9-]+)\/ai$/);
      if(ai){
        if(req.method!=='POST')return send(res,{error:'Method not allowed'},405);
        if(req.headers.origin&&req.headers.origin!==service.origin)return send(res,{error:'Invalid origin'},403);
        const session=service.previews.authorize(ai[1],req.headers['x-preview-key']),value=await body(req),controller=new AbortController();
        const abort=()=>{if(!res.writableEnded)controller.abort();};req.once('aborted',abort);res.once('close',abort);
        try{
          const response=await service.simulatorAi.request(session,value,{runId:req.headers['x-preview-run'],signal:controller.signal});
          if(res.destroyed)return;
          if(!value.stream)return send(res,response);
          const choice=response.choices[0],delta={...choice.message};
          if(delta.tool_calls)delta.tool_calls=delta.tool_calls.map((call,index)=>({...call,index}));
          const chunk=(delta,finish_reason)=>JSON.stringify({id:response.id,object:'chat.completion.chunk',created:response.created,model:response.model,choices:[{index:0,delta,finish_reason}]});
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
          res.end(`data: ${chunk(delta,null)}\n\ndata: ${chunk({},choice.finish_reason)}\n\ndata: [DONE]\n\n`);return;
        }finally{req.removeListener('aborted',abort);res.removeListener('close',abort);}
      }
      const match = url.pathname.match(/^\/session\/([a-f0-9-]+)\/(bundle|poll|ack|state|log|storage|ai-config)$/);
      if (match) {
        const s = service.previews.authorize(match[1], req.headers['x-preview-key']);
        if (match[2] === 'bundle') {if(req.headers['x-preview-run'])service.simulatorAi.run(s,req.headers['x-preview-run']);return send(res, { ...await service.projects.bundle(s.projectId), session: service.previews.public(s), cameraFixture: s.fixture, storage:await service.previews.storage.read(s.projectId) });}
        if (match[2] === 'ai-config') {if(req.method!=='GET')return send(res,{error:'Method not allowed'},405);service.simulatorAi.active(s.id);return send(res,{endpoint:`${service.origin}/session/${s.id}/ai`,apiStyle:'openai-chat-completions',defaultModel:'workbench-active-ai',shareVendorHeaders:false,headers:{'X-Preview-Key':s.key,'X-Preview-Run':s.aiRunId}});}
        if (match[2] === 'poll') { s.lastSeen = new Date().toISOString(); return send(res,{ commands:s.queue.splice(0,30), logGeneration:s.logGeneration, logsClearedAt:s.logsClearedAt || 0,ai:service.simulatorAi.status(s.id) }); }
        const value = await body(req);
        if (match[2] === 'storage') return send(res,await service.previews.storage.update(s.projectId,value));
        if (match[2] === 'ack') service.previews.acknowledge(s,value);
        if (match[2] === 'state') service.previews.update(s,value);
        if (match[2] === 'log') for (const entry of (value.entries || []).slice(0,80)) service.previews.log(s,entry.level,entry.message,entry.logGeneration ?? null,entry.createdAt,entry);
        return send(res,{ok:true});
      }
      if (req.headers.authorization !== `Bearer ${token}`) return send(res,{error:'Unauthorized'},401);
      const origin = req.headers.origin;
      if (origin && origin !== service.origin && origin !== 'null') return send(res,{error:'Invalid origin'},403);
      if (url.pathname === '/health') return send(res,{ok:true,version:APP_VERSION,pid:process.pid,toolDiscovery:'/api/tools'});
      if (url.pathname === '/api/tools' && req.method === 'GET') return send(res,await service.call('aiui_tools_list',{},'MCP-discovery'));
      if (url.pathname === '/api/call' && req.method === 'POST') { const value = await body(req);
        // An old MCP bridge can discover new tools before the client reconnects.
        if (value.actor === 'MCP' && value.userConfirmation !== 'mcp-form' && operationPrompt(value.tool,value.args || {})) {
          return send(res,{error:'需要在 AI 客户端确认，未执行。请重新连接新版工坊 MCP。'},409);
        }
        return send(res,{result:await service.call(value.tool,value.args,value.actor || 'client')}); }
      return send(res,{error:'Not found'},404);
    } catch(e) { if(!res.destroyed&&!res.writableEnded)send(res,{error:redact(e.message),deviceRequired:e.deviceRequired||undefined,diagnosticId:e.diagnosticId,sharedDiagnostics:e.sharedDiagnostics,deviceDiagnostic:e.deviceDiagnostic,recovery:e.recovery},400); }
  });
  try { await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); }); }
  catch(error) { await service.close(); throw error; }
  service.origin = `http://127.0.0.1:${server.address().port}`;
  service.mirroring.origin=service.origin;
  const connection = { origin:service.origin,token,pid:process.pid,version:APP_VERSION,startedAt:new Date().toISOString() };
  await atomicJson(path.join(home,'connection.json'),connection);
  service.sdk.start();
  service.knowledge.start(() => service.jobs.start('knowledge', null, context => service.syncKnowledge(context), { automatic: true }));
  service.skillRefresh=service.refreshAgentSkills().catch(()=>{});
  const close = async () => {
    await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    const file = path.join(home, 'connection.json'), current = await readJson(file, null);
    if (current?.token === token && current.origin === connection.origin) await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  };
  return {service,server,connection,close};
}
const canonicalEntry = async file => {
  const resolved = await fs.realpath(file).catch(() => null);
  return process.platform === 'win32' ? resolved?.toLowerCase() : resolved;
};
if (process.argv[1] && (await canonicalEntry(process.argv[1])) === (await canonicalEntry(fileURLToPath(import.meta.url)))) {
  const daemon = await startDaemon();
  process.stderr.write(`AIUI Workbench service: ${daemon.connection.origin}\n`);
  for (const event of ['SIGTERM','SIGINT']) process.once(event,async () => { await daemon.close(); process.exit(0); });
}
