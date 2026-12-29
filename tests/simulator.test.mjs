import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopNavigation } from '../renderer/desktop-navigation.mjs';
import { dragPose, updatePose, poseQuaternion, headQuaternion, rotateHeadVector, motionPose, turnPose, DEFAULT_KEYBOARD, NEUTRAL_POSE } from '../shared/pose.mjs';
import { bindMousePose } from '../preview/mouse-pose.mjs';
import { bindKeyboardPose, HEAD_KEYS } from '../preview/keyboard-pose.mjs';
import { forwardedHeadKey, typing } from '../renderer/head-keys.mjs';
import { SimulatorImu } from '../preview/imu.mjs';
import {headScene,rearSkullPoint} from '../renderer/head-scene.mjs';

test('desktop navigation coalesces long swipes, keyup-only aliases, and a held key', () => {
  const nav = new DesktopNavigation();
  const key=(type,code,timeStamp,repeat=false)=>nav.handle(type,{code,timeStamp,repeat});
  assert.equal(key('keyup','ArrowRight',0),1);
  for(let t=60;t<2000;t+=60)assert.equal(key('keyup',t%120?'ArrowDown':'ArrowRight',t),0);
  assert.equal(key('keyup','ArrowRight',2400),1);
  assert.equal(key('keyup','ArrowLeft',2410),-1);
  nav.reset();
  assert.equal(key('keydown','ArrowRight',3000),0);
  for(let t=3060;t<5000;t+=60)assert.equal(key('keydown','ArrowRight',t,true),0);
  assert.equal(key('keyup','ArrowRight',5000),1);
  assert.equal(key('keyup','ArrowDown',5010),0);
  assert.equal(key('keyup','ArrowRight',5400),1);
  assert.equal(key('keyup','Enter',5500),null);
});

test('delayed callbacks use original event times and reset on leaving the desktop', () => {
  const nav=new DesktopNavigation();
  assert.equal(nav.handle('keyup',{code:'ArrowRight',timeStamp:10}),1);
  // These events can be delivered after a long first paint; their timestamps
  // still belong to the original physical burst.
  for(const timeStamp of [20,35,100,200])assert.equal(nav.handle('keyup',{code:'ArrowDown',timeStamp}),0);
  nav.reset();
  assert.equal(nav.handle('keyup',{code:'ArrowDown',timeStamp:220}),1);
});

test('mouse movement maps right/up/roll to independent axes with finite limits', () => {
  assert.deepEqual(dragPose(NEUTRAL_POSE,80,-40,.25,false),{yaw:20,pitch:10,roll:0});
  assert.deepEqual(dragPose({yaw:20,pitch:10,roll:0},40,200,.25,true),{yaw:20,pitch:10,roll:10});
  assert.deepEqual(dragPose(NEUTRAL_POSE,10000,-10000,1,false),{yaw:180,pitch:89,roll:0});
  assert.deepEqual(dragPose(NEUTRAL_POSE,-10000,0,1,true),{yaw:0,pitch:0,roll:-180});
  assert.throws(()=>updatePose(NEUTRAL_POSE,{roll:NaN}),/有限数字/);
  assert.deepEqual(NEUTRAL_POSE,{yaw:0,pitch:0,roll:0});
});

test('sensor quaternions are normalized with the Android neutral gravity basis', () => {
  const zero=poseQuaternion(NEUTRAL_POSE);
  assert.ok(Math.abs(zero[0]-Math.SQRT1_2)<1e-12);
  assert.equal(zero[1],0);assert.equal(zero[2],0);
  assert.ok(Math.abs(zero[3]-Math.SQRT1_2)<1e-12);
  for(const p of [{yaw:180,pitch:89,roll:-180},{yaw:-60,pitch:-45,roll:40}]) {
    assert.ok(Math.abs(Math.hypot(...poseQuaternion(p))-1)<1e-12);
  }
});

test('IMU replay preserves sample times and missing channels through delayed delivery', async () => {
  const events = [];
  const imu = new SimulatorImu((type, detail) => events.push({ type, ...detail }), () => {});
  const { accelerometer, gyroscope } = imu.capabilities();
  accelerometer.start({ targetId:'a', sessionId:'first', frequency:50 });
  accelerometer.start({ targetId:'a', sessionId:'second', frequency:50 });
  accelerometer.stop({ targetId:'a', sessionId:'first' });
  gyroscope.start({ targetId:'g', sessionId:'gyro' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(events.map(event => event.sessionId), ['second','gyro']);

  imu.startReplay([{atMs:0,accel:[1,2,3]},{atMs:20,gyro:[4,5,6]},{atMs:75,accel:[7,8,9]}], 1000);
  imu.tick(NEUTRAL_POSE, 1060);
  assert.deepEqual(events.slice(2).map(({type,timestamp,x}) => [type,timestamp,x]), [
    ['accelerometer.reading',1000,1], ['gyroscope.reading',1020,4],
  ]);
  imu.tick(NEUTRAL_POSE, 1075);
  assert.deepEqual(imu.state().replay, {status:'finished',durationMs:75,sent:3,total:3});
  imu.tick(NEUTRAL_POSE, 1090);
  assert.ok(Math.abs(imu.state().values.accel[1] - 9.81) < 1e-10);
  imu.reset();
  assert.equal(imu.state().subscriptions.accel, 0);
  assert.equal(imu.state().replay, null);
});

test('wearer right, up and right tilt agree between the head and Android sensor vectors',()=>{
  const close=(actual,expected)=>actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-10,`${actual} != ${expected}`));
  // Independent physical landmarks: gaze is device -Z, crown is device +Y.
  const s=Math.SQRT1_2;
  for(const [pose,landmark,head,android] of [
    [{yaw:90,pitch:0,roll:0},[0,0,-1],[1,0,0],[1,0,0]],
    [{yaw:-90,pitch:0,roll:0},[0,0,-1],[-1,0,0],[-1,0,0]],
    [{yaw:0,pitch:45,roll:0},[0,0,-1],[0,s,-s],[0,s,s]],
    [{yaw:0,pitch:-45,roll:0},[0,0,-1],[0,-s,-s],[0,s,-s]],
    [{yaw:0,pitch:0,roll:45},[0,1,0],[s,s,0],[s,0,s]],
    [{yaw:0,pitch:0,roll:-45},[0,1,0],[-s,s,0],[-s,0,s]],
  ]){close(rotateHeadVector(landmark,headQuaternion(pose)),head);close(rotateHeadVector(landmark,poseQuaternion(pose)),android);}
  const gaze=rotateHeadVector([0,0,-1],headQuaternion({yaw:30,pitch:30,roll:25}));
  close(gaze,[Math.sqrt(3)/4,.5,-.75]);
  const worldGaze=rotateHeadVector([0,0,-1],poseQuaternion({yaw:30,pitch:30,roll:25}));close(worldGaze,[Math.sqrt(3)/4,.75,.5]);
});

test('the neutral rear view places lenses behind the skull and rear temples in front',()=>{
  const rear=headScene(NEUTRAL_POSE);
  assert.equal(rear.fromRear,true);
  assert.equal(rear.occluded([.4,.35,-.7]),true);
  assert.equal(rear.occluded([-.4,.35,-.7]),true);
  assert.equal(rear.occluded([0,.43,-.78]),true);
  assert.equal(rear.occluded([.89,.12,.38]),false);
  assert.equal(rear.occluded([-.89,.12,.38]),false);
  const forward=rear.direction([0,0,-1]);assert.deepEqual(forward,[0,0,-1],'Neutral gaze points directly away without camera yaw or tilt');
  assert.equal(rear.transform([0,.35,-1])[1],0,'Far eye-height points stay on the horizon');
  assert.equal(rear.transform([0,.35,1])[1],0,'Near eye-height points stay on the same horizon');
  assert.ok(headScene({yaw:30,pitch:0,roll:0}).direction([0,0,-1])[0]>0,'Wearer right remains screen right');
  assert.equal(headScene({yaw:180,pitch:0,roll:0}).occluded([.4,.35,-.7]),false,'Lenses face the observer only after the wearer turns around');
  const front=headScene({yaw:180,pitch:0,roll:0});assert.equal(front.fromRear,false);
  const crown=rearSkullPoint(-.16,1.08);assert.equal(rear.occluded(crown),false);assert.equal(front.occluded(crown),true,'Posterior crown detail cannot become a frontal-face feature');
});

test('automatic motion starts at the current pose and respects amplitude and period', () => {
  const origin={yaw:10,pitch:-4,roll:5,connected:false};
  const motion={pattern:'yaw',amplitude:20,periodMs:4000};
  assert.deepEqual(motionPose(origin,motion,0),origin);
  assert.equal(motionPose(origin,motion,1000).yaw,30);
  assert.equal(motionPose(origin,motion,3000).yaw,-10);
  assert.deepEqual(motionPose(origin,motion,4000),origin);
  assert.equal(motionPose(origin,{...motion,pattern:'pitch'},1000).pitch,16);
  assert.equal(motionPose(origin,{...motion,pattern:'roll'},1000).roll,25);
  assert.equal(motionPose(origin,motion,1000).connected,false);
});

test('mouse follows with no button, anchors on entry, freezes on leave, and preserves clicks', t => {
  const oldWindow=globalThis.window,oldDocument=globalThis.document;
  globalThis.window=new EventTarget();globalThis.document=new EventTarget();
  const canvas=new EventTarget();canvas.focus=()=>{};
  let pose={...NEUTRAL_POSE},taps=0,interactions=0,enabled=true,forwarded=0;
  const input=bindMousePose(canvas,{getPose:()=>pose,getOptions:()=>({enabled,sensitivity:.25}),ready:()=>true,onPose:p=>pose=p,onDrag:()=>{},onTap:()=>taps++,onInteract:()=>interactions++});
  t.after(()=>{input.destroy();globalThis.window=oldWindow;globalThis.document=oldDocument;});
  canvas.addEventListener('pointermove',()=>forwarded++);
  function pointer(type,x,y,extra={}){const e=new Event(type,{cancelable:true});Object.assign(e,{pointerId:1,pointerType:'mouse',clientX:x,clientY:y,buttons:0,button:0,shiftKey:false,...extra});canvas.dispatchEvent(e);return e;}
  pointer('pointerenter',100,100);pointer('pointermove',180,60);
  assert.deepEqual(pose,{yaw:20,pitch:10,roll:0});assert.equal(forwarded,0);
  pointer('pointermove',220,80,{shiftKey:true});assert.deepEqual(pose,{yaw:20,pitch:10,roll:10});
  pointer('pointerleave',300,200);pointer('pointerenter',20,20);pointer('pointermove',20,20);
  assert.deepEqual(pose,{yaw:20,pitch:10,roll:10});
  pointer('pointerdown',20,20,{buttons:1});pointer('pointerup',20,20);assert.equal(taps,1);
  pointer('pointerdown',20,20,{buttons:1});pointer('pointermove',40,20,{buttons:1});pointer('pointerup',40,20);assert.equal(taps,1);
  enabled=false;const before={...pose};pointer('pointermove',100,100);assert.deepEqual(pose,before);assert.equal(forwarded,1);assert.ok(interactions>0);
});

test('held-key turning keeps one diagonal speed and an independent roll axis', () => {
  assert.deepEqual({...DEFAULT_KEYBOARD},{enabled:true,speed:60});
  assert.deepEqual(turnPose(NEUTRAL_POSE,{yaw:1,pitch:0,roll:0},10),{yaw:10,pitch:0,roll:0});
  const diagonal=turnPose(NEUTRAL_POSE,{yaw:1,pitch:1,roll:0},10);
  assert.equal(diagonal.yaw,7.07);assert.equal(diagonal.pitch,7.07);assert.equal(diagonal.roll,0);
  assert.deepEqual(turnPose(NEUTRAL_POSE,{yaw:0,pitch:0,roll:-1},10),{yaw:0,pitch:0,roll:-10});
  assert.deepEqual(turnPose(NEUTRAL_POSE,{yaw:0,pitch:1,roll:0},1000),{yaw:0,pitch:89,roll:0});
  assert.deepEqual(turnPose({yaw:170,pitch:0,roll:0},{yaw:1,pitch:0,roll:0},100),{yaw:180,pitch:0,roll:0});
});

test('keyboard head control turns while held, keeps temple and foreign keys, and releases cleanly', t => {
  const oldWindow=globalThis.window,oldDocument=globalThis.document;
  globalThis.window=new EventTarget();globalThis.document=new EventTarget();
  const doc=globalThis.document;doc.hidden=false;
  let pose={...NEUTRAL_POSE},interactions=0,held=[],isReady=true;
  const options={...DEFAULT_KEYBOARD};
  const input=bindKeyboardPose({getPose:()=>pose,getOptions:()=>options,ready:()=>isReady,onPose:next=>pose=next,onInteract:()=>interactions++,onHeld:codes=>held=codes});
  t.after(()=>{input.destroy();globalThis.window=oldWindow;globalThis.document=oldDocument;});
  // A later listener on the same target stands in for the app: whatever the
  // page does not take over must still reach it.
  const seen=[];globalThis.window.addEventListener('keydown',event=>seen.push(event.code));globalThis.window.addEventListener('keyup',event=>seen.push('up:'+event.code));
  function key(type,code,extra={}){const event=new Event(type,{cancelable:true});Object.assign(event,{code,shiftKey:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,repeat:false,...extra});globalThis.window.dispatchEvent(event);return event;}
  function turn(from,to){input.tick(from);const next=input.tick(to);if(next)pose=next;return next;}

  // One physical swipe stays one discrete action: no temple key is a head key.
  for(const code of ['ArrowRight','ArrowDown','ArrowLeft','ArrowUp','Enter','Backspace','Escape','Space'])assert.equal(HEAD_KEYS[code],undefined);
  assert.equal(key('keydown','ArrowRight').defaultPrevented,false);
  assert.deepEqual(seen,['ArrowRight']);assert.deepEqual(held,[]);

  // Holding a key integrates real time; auto-repeat never adds a second press.
  assert.equal(key('keydown','KeyW').defaultPrevented,true);
  assert.deepEqual(held,['KeyW']);assert.equal(interactions,1);
  key('keydown','KeyW',{repeat:true});assert.deepEqual(held,['KeyW']);assert.equal(interactions,1);
  assert.equal(turn(1000,1000),null);
  assert.equal(turn(1000,1050).pitch,3);
  assert.equal(turn(1050,9050).pitch,9);
  assert.equal(key('keyup','KeyW').defaultPrevented,true);
  assert.deepEqual(held,[]);assert.deepEqual(seen,['ArrowRight']);

  // A tap shorter than one frame still moves the head by one frame.
  const before={...pose};key('keydown','KeyA');key('keyup','KeyA');
  assert.equal(pose.yaw,before.yaw-1);

  // Shift accelerates while held and restores the base rate afterwards.
  key('keydown','ShiftLeft');key('keydown','KeyE');turn(2000,2000);
  assert.equal(turn(2000,2100).roll,15);
  key('keyup','KeyE');key('keyup','ShiftLeft');key('keydown','KeyE');turn(3000,3000);
  assert.equal(turn(3000,3100).roll,21);
  key('keyup','KeyE');

  // Browser shortcuts, disabled control and unowned releases stay with the app.
  assert.equal(key('keydown','KeyS',{metaKey:true}).defaultPrevented,false);
  assert.equal(key('keyup','KeyD').defaultPrevented,false);
  assert.ok(seen.includes('KeyS')&&seen.includes('up:KeyD'));
  options.enabled=false;assert.equal(key('keydown','KeyW').defaultPrevented,false);assert.deepEqual(held,[]);
  options.enabled=true;

  // Focus loss, a hidden page or a lost runtime release every key without moving.
  const frozen={...pose};
  key('keydown','KeyD');globalThis.window.dispatchEvent(new Event('blur'));assert.deepEqual(held,[]);
  key('keydown','KeyD');doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert.deepEqual(held,[]);
  doc.hidden=false;key('keydown','KeyD');isReady=false;assert.equal(input.tick(4000),null);assert.deepEqual(held,[]);
  isReady=true;assert.deepEqual(pose,frozen);

  // Keys forwarded by the workbench window behave like local ones.
  assert.equal(input.forward({code:'KeyQ',down:true,shift:false}),true);assert.deepEqual(held,['KeyQ']);
  assert.equal(turn(5000,5000),null);assert.equal(turn(5000,5100).roll,frozen.roll-6);
  assert.equal(input.forward({code:'KeyQ',down:false}),true);assert.deepEqual(held,[]);
  assert.equal(input.forward({code:'ArrowRight',down:true}),false);
});

test('the workbench forwards head keys only when they are not being typed', () => {
  const event=(type,code,extra={})=>({type,code,shiftKey:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,target:{tagName:'BODY'},...extra});
  assert.deepEqual(forwardedHeadKey(event('keydown','KeyW')),{code:'KeyW',down:true,shift:false});
  assert.deepEqual(forwardedHeadKey(event('keyup','KeyW',{shiftKey:true})),{code:'KeyW',down:false,shift:true});
  // Temple keys, shortcuts and text entry stay with whoever owns them.
  for(const code of ['ArrowRight','ArrowUp','Enter','Backspace','Escape','Space'])assert.equal(forwardedHeadKey(event('keydown',code)),null);
  for(const modifier of ['ctrlKey','metaKey','altKey'])assert.equal(forwardedHeadKey(event('keydown','KeyS',{[modifier]:true})),null);
  assert.equal(forwardedHeadKey(event('keydown','KeyS',{isComposing:true})),null);
  assert.equal(forwardedHeadKey(event('keydown','KeyW',{target:{tagName:'INPUT',type:'number'}})),null);
  assert.equal(forwardedHeadKey(event('keydown','KeyW',{target:{tagName:'TEXTAREA'}})),null);
  assert.equal(forwardedHeadKey(event('keydown','KeyW',{target:{tagName:'DIV',isContentEditable:true}})),null);
  // A slider or switch keeps focus without swallowing the head keys.
  assert.equal(typing({tagName:'INPUT',type:'range'}),false);
  assert.equal(typing({tagName:'INPUT',type:'checkbox'}),false);
  assert.equal(typing({tagName:'BUTTON'}),false);
  assert.equal(typing({tagName:'INPUT',type:'text'}),true);
  assert.equal(typing(null),false);
});

test('delayed UI snapshots cannot drop displacement during one continuous mouse movement', t => {
  const oldWindow=globalThis.window,oldDocument=globalThis.document;
  globalThis.window=new EventTarget();globalThis.document=new EventTarget();
  const canvas=new EventTarget();canvas.focus=()=>{};const emitted=[];
  const input=bindMousePose(canvas,{getPose:()=>NEUTRAL_POSE,getOptions:()=>({enabled:true,sensitivity:.25}),ready:()=>true,onPose:p=>emitted.push(p),onDrag:()=>{},onTap:()=>{},onInteract:()=>{}});
  t.after(()=>{input.destroy();globalThis.window=oldWindow;globalThis.document=oldDocument;});
  for(const [type,clientX] of [['pointerenter',100],['pointermove',110],['pointermove',120],['pointermove',140]]) {
    const e=new Event(type,{cancelable:true});Object.assign(e,{clientX,clientY:100,pointerId:1,pointerType:'mouse',buttons:0});canvas.dispatchEvent(e);
  }
  assert.equal(emitted.at(-1).yaw,10);
});
