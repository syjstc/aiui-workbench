import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright';
import {startDaemon} from '../core/daemon.mjs';
import {startWeb} from '../web/server.mjs';
import {poseQuaternion} from '../shared/pose.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const webMode=process.env.AIUI_SIMULATOR_WEB==='1';
const home=path.join(root,'.local/simulator-qa',String(Date.now())),output=path.join(root,'output/qa',webMode?'simulator-web':'simulator');
await fs.mkdir(output,{recursive:true});
const report={checks:[],errors:[],simulated:true,deviceAcceptance:false};
const daemon=await startDaemon(home);
const call=(tool,args={},actor='qa')=>daemon.service.call(tool,args,actor);
const app=await electron.launch({args:[root],cwd:root,env:{...process.env,AIUI_WORKBENCH_HOME:home,ELECTRON_RUN_AS_NODE:''}});
let page=await app.firstWindow(),gateway;await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.hide();});
if(webMode){gateway=await startWeb({home,client:{connection:daemon.connection,call}});const next=app.waitForEvent('window');await app.evaluate(async({BrowserWindow},url)=>{const w=new BrowserWindow({show:false,width:1440,height:940,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});w.webContents.setBackgroundThrottling(false);await w.loadURL(url);},gateway.url);page=await next;}
page.on('pageerror',e=>report.errors.push(e.message));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=20000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await pause(100);}throw new Error('等待模拟器状态超时');}
async function check(name,fn){await fn();report.checks.push({name,passed:true});console.log('PASS',name);}
let preview;
async function openProject(name) {
 const switcher=page.getByRole('combobox',{name:'切换项目',exact:true});
 if(await switcher.count())await switcher.selectOption({label:name});
 else await page.getByRole('heading',{name,exact:true}).click();
 await page.getByRole('button',{name:'模拟器',exact:true}).click();
}
const state=async()=>call('aiui_preview_state',{sessionId:preview.id});
const act=(action,parameters={})=>call('aiui_preview_action',{sessionId:preview.id,action,parameters});
const logs=async()=> (await call('aiui_preview_logs',{sessionId:preview.id,limit:300})).logs;
async function running(){await page.frameLocator('iframe').locator('#status').waitFor({state:'hidden',timeout:45000});await page.getByRole('button',{name:'鼠标模拟 3DoF',exact:true}).waitFor();await until(async()=>!(await page.getByRole('button',{name:'鼠标模拟 3DoF',exact:true}).isDisabled()));const id=new URL(await page.locator('iframe').getAttribute('src')).searchParams.get('session');preview=await until(async()=>(await call('aiui_status')).previews.find(s=>s.id===id&&s.status==='ready'));}
async function drag(locator,dx,dy,{shift=false,button=null}={}){
  await page.mouse.move(100,400);await locator.scrollIntoViewIfNeeded();const box=await locator.boundingBox();assert.ok(box);
  const x=box.x+box.width/2,y=box.y+box.height/2;
  if(shift)await page.keyboard.down('Shift');await page.mouse.move(x,y);if(button)await page.mouse.down({button});await page.mouse.move(x+dx,y+dy,{steps:12});if(button)await page.mouse.up({button});if(shift)await page.keyboard.up('Shift');
}
async function poseMatches(expected){return until(async()=>{const p=(await state()).state.pose;return Object.entries(expected).every(([k,v])=>Math.abs(p[k]-v)<.6)&&p;});}
const fixture=`<script def>{"navigationBarTitleText":""}</script><script setup>
export default {
 data:{readout:'等待姿态',taps:0,holds:0},
 onLoad(){this.sensor=null;this.last=0;this.clearInput();},
 onShow(){this.sensor=new AbsoluteOrientationSensor({frequency:60});this.sensor.addEventListener('reading',()=>{if(Date.now()-this.last<200)return;this.last=Date.now();const q=Array.from(this.sensor.quaternion);console.info('POSE_PROBE',JSON.stringify({q,taps:this.data.taps}));this.setData({readout:q.map(v=>v.toFixed(3)).join('  ')});});this.sensor.start();},
 onHide(){if(this.sensor)this.sensor.stop();this.clearInput();},onUnload(){if(this.sensor)this.sensor.stop();this.clearInput();},
 clearInput(){if(this.holdTimer!==undefined&&this.holdTimer!==null)clearTimeout(this.holdTimer);this.holdTimer=null;this.holdStart=null;this.held=false;},
 hold(){if(this.held)return;this.held=true;this.setData({holds:this.data.holds+1});console.info('PROBE_LONGPRESS',this.data.holds);},
 onKeyDown(e){if(['Enter','Backspace'].includes(e.code))e.preventDefault();if(e.code==='Enter'&&this.holdStart===null){this.holdStart=Date.now();console.info('PROBE_CONFIRM_DOWN');this.holdTimer=setTimeout(()=>this.hold(),600);}},
 onKeyUp(e){if(e.code==='Enter'){e.preventDefault();const durationMs=this.holdStart===null?0:Date.now()-this.holdStart;if(this.holdTimer!==null)clearTimeout(this.holdTimer);this.holdTimer=null;if(durationMs>=600)this.hold();console.info('PROBE_CONFIRM_RELEASE',JSON.stringify({durationMs,held:this.held}));if(!this.held)this.tap();this.clearInput();}if(e.code==='Backspace'){e.preventDefault();window.close();}},
 tap(){this.setData({taps:this.data.taps+1});console.info('PROBE_TAP',this.data.taps);}
};
</script><page><view class="root" bindtap="tap"><text class="title">3DoF 姿态测试</text><text>移动鼠标，观察姿态传感器</text><text>{{readout}}</text><text>确认次数 {{taps}} · 长按次数 {{holds}}</text><text>返回键退出到桌面</text></view></page><style>.root{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;background:#000;color:#b6ef9f;font-size:14px}.title{font-size:26px;}</style>`;
try{
 await page.getByRole('button',{name:'切换到中文',exact:true}).click();
 await check('项目列表不显示尚未选中的项目操作',async()=>{
  await page.getByRole('heading',{name:'我的项目',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'模拟器',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'构建与上传',exact:true}).count(),0);
 });
 const directory=path.join(home,'projects','probe');
 await fs.mkdir(path.join(directory,'pages/index'),{recursive:true});
 await fs.writeFile(path.join(directory,'app.json'),JSON.stringify({name:'姿态测试',version:'1.0.0',pages:['pages/index/index'],permissions:[]}));
 await fs.writeFile(path.join(directory,'pages/index/index.ink'),fixture);
 const probe=await call('aiui_project_import',{directory});
 await check('项目内运行真实 Ink 应用',async()=>{
  await openProject(probe.name);await running();assert.equal(preview.projectId,probe.id);
  await until(async()=>(await state()).state.sensorSessions===1);
  await page.screenshot({path:path.join(output,'01-project-simulator.png')});
 });
 await check('切到工坊工具再返回，保留项目页签和同一个 Ink 画面',async()=>{
  const frame=await page.locator('iframe').elementHandle();
  const sidebar=page.locator('.sidebar');
  await page.getByRole('button',{name:'相机',exact:true}).click();
  await sidebar.getByRole('button',{name:'连接 AI 工具',exact:true}).click();
  assert.equal(await sidebar.getByRole('combobox',{name:'切换项目',exact:true}).inputValue(),probe.id);
  await sidebar.getByRole('button',{name:'我的项目',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'模拟器',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await page.getByRole('button',{name:'相机',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await frame.evaluate(node=>node===document.querySelector('iframe')),true);
  assert.equal((await state()).id,preview.id);
  await page.getByRole('button',{name:'镜腿',exact:true}).click();
 });
 const screen=()=>page.frameLocator('iframe').locator('#screen');
 await check('静音切换保留运行进度，重新打开项目模拟器时保留设置',async()=>{
  const mute=page.getByRole('button',{name:'预览静音',exact:true});
  const outputLevel=()=>screen().evaluate(()=>window.previewAudioProbe.gain.gain.value);
  await screen().evaluate(()=>{
   const context=new AudioContext(), source=context.createOscillator(), createGain=context.createGain.bind(context);
   const probe={context,source};
   context.createGain=()=>{const gain=createGain();probe.gain=gain;return gain;};
   source.connect(context.destination);
   source.start();
   window.previewAudioProbe=probe;
  });
  assert.equal(await outputLevel(),1);
  await mute.click();
  await until(async()=>await outputLevel()===0);
  assert.equal(await mute.getAttribute('aria-pressed'),'true');
  await mute.click();
  await until(async()=>await outputLevel()===1);
  assert.equal((await state()).id,preview.id);
  await screen().evaluate(()=>window.previewAudioProbe.context.close());
  await mute.click();
  await page.getByRole('navigation',{name:'当前项目'}).getByRole('button',{name:'概览',exact:true}).click();
  assert.equal(await page.locator('iframe').count(),0);
  await page.getByRole('button',{name:'运行项目',exact:true}).click();
  await running();
  assert.equal(await mute.getAttribute('aria-pressed'),'true');
  assert.equal(new URL(await page.locator('iframe').getAttribute('src')).searchParams.get('muted'),'1');
  await mute.click();
  assert.equal(await mute.getAttribute('aria-pressed'),'false');
 });
 await check('画面内无按键移动同时改变 yaw/pitch，且不误触确认',async()=>{
  await drag(screen(),80,-40);await poseMatches({yaw:20,pitch:10,roll:0});assert.equal((await logs()).filter(l=>l.message.includes('PROBE_TAP')).length,0);
  const q=poseQuaternion({yaw:20,pitch:10,roll:0});await until(async()=>(await logs()).some(l=>{const match=l.message.match(/POSE_PROBE (\{.*\})/);return match&&JSON.parse(match[1]).q.every((v,i)=>Math.abs(v-q[i])<.001);}));
 });
 await check('Shift 移动和右键移动独立控制侧倾',async()=>{await drag(screen(),40,20,{shift:true});await poseMatches({yaw:20,pitch:10,roll:10});await drag(screen(),-20,0,{button:'right'});await poseMatches({yaw:20,pitch:10,roll:5});});
 await check('头部模型可无按键移动控制，应用与角度读数同步',async()=>{await page.getByRole('button',{name:'头部动作',exact:true}).click();await drag(page.locator('.head-model canvas'),40,0);await poseMatches({yaw:30,pitch:10,roll:5});assert.equal(await page.locator('[data-axis="yaw"]').textContent(),'30.0°');await page.screenshot({path:path.join(output,'02-head-model-pose.png')});});
 await check('画面内 W A S D 与 Q E 连续转动头部，镜腿方向键与确认不受影响',async()=>{
  await act('pose',{yaw:0,pitch:0,roll:0});await act('keyboard',{enabled:true,speed:60});
  const taps=(await logs()).filter(l=>l.message.includes('PROBE_TAP')).length;
  await screen().focus();
  await page.keyboard.down('KeyD');await pause(400);await page.keyboard.up('KeyD');
  await until(async()=>{const p=(await state()).state.pose;return p.yaw>8;});
  await page.keyboard.down('KeyW');await pause(300);await page.keyboard.up('KeyW');
  await until(async()=>{const p=(await state()).state.pose;return p.pitch>4;});
  await page.keyboard.down('KeyE');await until(async()=>(await state()).state.keyboard.held.includes('KeyE'));await page.keyboard.up('KeyE');
  await until(async()=>!(await state()).state.keyboard.held.length);
  const turned=(await state()).state.pose;assert.ok(turned.roll>0);
  await page.keyboard.press('ArrowRight');await pause(250);
  assert.deepEqual((await state()).state.pose,turned);
  assert.equal((await logs()).filter(l=>l.message.includes('PROBE_TAP')).length,taps);
 });
 await check('焦点在工坊窗口时也能键盘转头，开关与转速生效，关闭后按键交还应用',async()=>{
  await act('pose',{yaw:0,pitch:0,roll:0});
  await page.getByRole('button',{name:'头部动作',exact:true}).click();
  await page.getByRole('slider',{name:'键盘转速',exact:true}).fill('120');await until(async()=>(await state()).state.keyboard.speed===120);
  await page.keyboard.down('KeyA');await pause(350);await page.keyboard.up('KeyA');
  await until(async()=>(await state()).state.pose.yaw<-15);
  await page.getByRole('checkbox',{name:'键盘转头',exact:true}).click();await until(async()=>(await state()).state.keyboard.enabled===false);
  const frozen=(await state()).state.pose;await page.keyboard.down('KeyD');await pause(250);await page.keyboard.up('KeyD');
  assert.deepEqual((await state()).state.pose,frozen);
  await page.getByRole('checkbox',{name:'键盘转头',exact:true}).click();await until(async()=>(await state()).state.keyboard.enabled);
  await act('keyboard',{speed:60});await until(async()=>(await state()).state.keyboard.speed===60);
 });
 await check('回正、灵敏度、精确滑条和外部姿态同步',async()=>{
  await page.getByRole('button',{name:'姿态回正',exact:true}).click();await poseMatches({yaw:0,pitch:0,roll:0});
  await page.getByText('精确姿态',{exact:true}).click();
  await page.getByRole('slider',{name:'鼠标灵敏度',exact:true}).fill('0.5');await until(async()=>(await state()).state.mouse.sensitivity===.5);await drag(screen(),40,0);await poseMatches({yaw:20});
  await page.getByRole('slider',{name:'左右转头',exact:true}).fill('-12');await poseMatches({yaw:-12});
  await act('pose',{yaw:8,pitch:-5,roll:12});await until(async()=>await page.getByRole('slider',{name:'左右转头',exact:true}).inputValue()==='8');
 });
 await check('自动演示幅度与周期生效，画面内无按键鼠标可立即接管',async()=>{
  await act('pose',{yaw:0,pitch:0,roll:0});await page.getByText('自动演示头部动作',{exact:true}).click();
  await page.getByRole('button',{name:'组合动作',exact:true}).click();await page.getByRole('slider',{name:'动作幅度',exact:true}).fill('25');await page.getByRole('slider',{name:'演示周期',exact:true}).fill('2');
  await page.getByRole('button',{name:'开始演示',exact:true}).click();await until(async()=>{const s=(await state()).state;return s.motion.enabled&&Math.abs(s.pose.yaw)>3&&Math.abs(s.pose.pitch)>1;});
  await page.screenshot({path:path.join(output,'03-auto-motion.png')});await drag(screen(),20,0);await until(async()=>(await state()).state.motion.enabled===false);await pause(220);const p=(await state()).state.pose;await pause(350);assert.deepEqual((await state()).state.pose,p);
 });
 await check('停止演示保持姿态，手动移动头模同样接管',async()=>{
  await page.getByRole('button',{name:'开始演示',exact:true}).click();await until(async()=>(await state()).state.motion.enabled);
  await drag(page.locator('.head-model canvas'),-30,0);await until(async()=>(await state()).state.motion.enabled===false);
  await page.getByRole('button',{name:'开始演示',exact:true}).click();await page.getByRole('button',{name:'停止演示',exact:true}).click();await until(async()=>(await state()).state.motion.enabled===false);
 });
 await check('关闭 3DoF 后鼠标直接操作应用，开启后单击确认',async()=>{
  const before=(await logs()).filter(l=>l.message.includes('PROBE_TAP')).length;
  await page.getByRole('button',{name:'鼠标模拟 3DoF',exact:true}).click();await until(async()=>(await state()).state.mouse.enabled===false);const p=(await state()).state.pose;
  await screen().click();await until(async()=>(await logs()).filter(l=>l.message.includes('PROBE_TAP')).length===before+1);assert.deepEqual((await state()).state.pose,p);
  await page.getByRole('button',{name:'鼠标模拟 3DoF',exact:true}).click();await until(async()=>(await state()).state.mouse.enabled);await screen().click();await until(async()=>(await logs()).filter(l=>l.message.includes('PROBE_TAP')).length===before+2);
 });
 await check('长按按钮使用所选时长，只触发一次且释放不产生单击',async()=>{
  await page.getByRole('button',{name:'镜腿',exact:true}).click();
  await page.getByText('长按设置与事件测试',{exact:true}).click();
  await page.getByRole('slider',{name:'长按时长',exact:true}).fill('1.1');
  const sequence=(await logs()).at(-1)?.sequence||0;
  await page.getByRole('button',{name:'长按镜腿',exact:false}).click();
  assert.ok(await page.getByRole('button',{name:'正在长按…',exact:false}).isDisabled());
  assert.ok(await page.getByRole('button',{name:'点按确认',exact:true}).isDisabled());
  await until(async()=>(await logs()).some(l=>l.sequence>sequence&&l.message.includes('PROBE_CONFIRM_RELEASE')));
  const fresh=(await logs()).filter(l=>l.sequence>sequence);
  for(const marker of ['PROBE_CONFIRM_DOWN','PROBE_LONGPRESS','PROBE_CONFIRM_RELEASE'])assert.equal(fresh.filter(l=>l.message.includes(marker)).length,1,marker);
  assert.equal(fresh.filter(l=>l.message.includes('PROBE_TAP')).length,0);
  const release=JSON.parse(fresh.find(l=>l.message.includes('PROBE_CONFIRM_RELEASE')).message.split('PROBE_CONFIRM_RELEASE ')[1]);
  // Allow 2 ms for the integer app clock / browser timer resolution.
  assert.ok(release.durationMs>=1098);assert.equal(release.held,true);
  report.longpressRelease=release;
  await until(async()=>!(await page.getByRole('button',{name:'长按镜腿',exact:false}).isDisabled()));
  await page.screenshot({path:path.join(output,'06-longpress.png')});
 });
 await check('MCP 自动回放支持默认长按，随后单击和 keyup-only 各触发一次',async()=>{
  const job=await call('aiui_preview_test',{projectId:probe.id,reload:false,capture:false,steps:[
   {action:'longpress',expect:{logContains:'PROBE_LONGPRESS',logCount:{contains:'PROBE_TAP',count:0}}},
   {action:'tap',expect:{logCount:{contains:'PROBE_TAP',count:1}}},
   {action:'key',parameters:{code:'Enter',type:'keyup'},expect:{logCount:{contains:'PROBE_TAP',count:1}}},
  ]});
  assert.equal(job.status,'succeeded',JSON.stringify(job));report.longpressAutomation=job.result;
 });
 await check('画面聚焦后按住 Enter 支持长按，键盘自动重复不重复触发',async()=>{
  const sequence=(await logs()).at(-1)?.sequence||0;
  await screen().focus();await page.keyboard.down('Enter');await pause(700);await page.keyboard.down('Enter');await page.keyboard.up('Enter');
  await until(async()=>(await logs()).some(l=>l.sequence>sequence&&l.message.includes('PROBE_CONFIRM_RELEASE')));
  const fresh=(await logs()).filter(l=>l.sequence>sequence);
  assert.equal(fresh.filter(l=>l.message.includes('PROBE_LONGPRESS')).length,1);
  assert.equal(fresh.filter(l=>l.message.includes('PROBE_TAP')).length,0);
 });
 await check('应用主动退出返回桌面，可以再次启动',async()=>{
  await screen().press('Backspace');await page.getByRole('region',{name:'模拟器桌面'}).waitFor();assert.equal((await state()).status,'closed');
  await page.getByRole('button',{name:'运行应用',exact:true}).click();await running();await until(async()=>(await state()).state.sensorSessions===1);
 });
 await check('固定回桌面入口停止实例、清理输入和自动演示',async()=>{
  await act('pose_motion',{enabled:true});await page.getByRole('button',{name:'回到桌面',exact:true}).click();await page.getByRole('region',{name:'模拟器桌面'}).waitFor();
  const s=(await state()).state;assert.equal(s.running,false);assert.equal(s.sensorSessions,0);assert.equal(s.motion.enabled,false);assert.equal(s.mouse.dragging,false);assert.deepEqual(s.keyboard.held,[]);
 });
 await check('公开姿态示例可在项目内启动并接收鼠标姿态',async()=>{
  const p=await call('aiui_project_import',{directory:path.resolve(root,'examples/motion-lab')});report.projectRevision=p.revision;
  await openProject(p.name);await running();assert.equal(preview.projectId,p.id);
  await act('tap');await drag(screen(),48,-16);await poseMatches({yaw:12,pitch:4});
  await until(async()=>(await logs()).some(l=>l.message.includes('MOTION_READING')));
  await page.screenshot({path:path.join(output,'04-motion-lab.png')});
 });
 await check('最小窗口仍能访问桌面与姿态控制',async()=>{
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().at(-1).setSize(1080,740));await pause(200);
  assert.ok(await page.locator('.simulation-layout').evaluate(n=>n.getBoundingClientRect().right<=window.innerWidth));
  await page.getByRole('button',{name:'回到桌面',exact:true}).click();await page.getByRole('region',{name:'模拟器桌面'}).waitFor();await page.screenshot({path:path.join(output,'05-desktop-compact.png')});
 });
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.error=error.stack;try{await page.screenshot({path:path.join(output,'failure.png')});report.headEvents=await page.evaluate(()=>window.headEvents);report.pointerEvents=await page.frameLocator('iframe').locator('#screen').evaluate(()=>window.pointerEvents).catch(()=>[]);report.previews=(await call('aiui_status')).previews;report.logs=preview?await logs():[];}catch{}throw error;}
finally{report.finishedAt=new Date().toISOString();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await app.close();await gateway?.close();await daemon.close();}
