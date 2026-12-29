import { turnPose } from '../shared/pose.mjs';

// Physical key positions, so other layouts keep the same hand shape. Wearer
// coordinates: W/S look up/down, A/D turn left/right, Q/E tilt. Temple keys
// (arrows, Enter, Backspace, Escape, Space) are deliberately absent: one
// physical swipe must stay one discrete action.
export const HEAD_KEYS = Object.freeze({
  KeyW: ['pitch', 1], KeyS: ['pitch', -1],
  KeyA: ['yaw', -1], KeyD: ['yaw', 1],
  KeyQ: ['roll', -1], KeyE: ['roll', 1],
});
const SHIFT = new Set(['ShiftLeft', 'ShiftRight']);
const FAST = 2.5;
const FRAME_MS = 1000 / 60;
// A stalled frame or a hidden tab never turns into one large jump.
const MAX_STEP_MS = 100;

export function bindKeyboardPose({ getPose, getOptions, ready, onPose, onInteract, onHeld }) {
  const held = new Map();
  const listeners = [];
  let last = null, fast = false;

  const listen = (target, name, handler) => {
    target.addEventListener(name, handler, true);
    listeners.push(() => target.removeEventListener(name, handler, true));
  };
  const consume = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const canOwn = () => !!getOptions().enabled && !!ready();
  const rate = () => getOptions().speed * (fast ? FAST : 1);
  const notify = () => onHeld?.([...held.keys()]);

  function intent(codes) {
    const result = { yaw: 0, pitch: 0, roll: 0 };
    for (const code of codes) {
      const axis = HEAD_KEYS[code];
      if (axis) result[axis[0]] += axis[1];
    }
    return result;
  }

  function press(code) {
    if (!HEAD_KEYS[code] || held.has(code)) return false;
    held.set(code, { moved: false });
    onInteract();
    notify();
    return true;
  }

  function release(code) {
    const entry = held.get(code);
    if (!entry) return false;
    held.delete(code);
    // A tap shorter than one frame still has to move the head a little.
    if (!entry.moved && canOwn()) onPose(turnPose(getPose(), intent([code]), rate() * FRAME_MS / 1000));
    if (!held.size) last = null;
    notify();
    return true;
  }

  function cancel() {
    if (!held.size && !fast) return;
    held.clear();
    last = null;
    fast = false;
    notify();
  }

  // Called from the simulator frame loop; returns the next pose or null.
  function tick(now) {
    if (!held.size) { last = null; return null; }
    if (!canOwn()) { cancel(); return null; }
    const elapsed = last === null ? 0 : Math.min(Math.max(now - last, 0), MAX_STEP_MS);
    last = now;
    if (!elapsed) return null;
    for (const entry of held.values()) entry.moved = true;
    return turnPose(getPose(), intent(held.keys()), rate() * elapsed / 1000);
  }

  // Keys forwarded by the workbench window while the canvas has no focus.
  function forward({ code, down, shift } = {}) {
    if (!HEAD_KEYS[code]) return false;
    if (!down) return release(code);
    if (!canOwn()) return false;
    if (shift) fast = true;
    return press(code);
  }

  listen(window, 'keydown', event => {
    if (SHIFT.has(event.code)) { fast = true; return; }
    if (!HEAD_KEYS[event.code] || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (!canOwn()) return;
    consume(event);
    if (event.shiftKey) fast = true;
    press(event.code);
  });
  listen(window, 'keyup', event => {
    if (SHIFT.has(event.code)) { fast = false; return; }
    // Only keys this page took over are consumed. Anything else, including a
    // release whose press arrived before the runtime was ready, reaches the app.
    if (!held.has(event.code)) return;
    consume(event);
    release(event.code);
  });
  listen(window, 'blur', cancel);
  listen(document, 'visibilitychange', () => { if (document.hidden) cancel(); });

  return {
    press, release, cancel, tick, forward,
    held: () => [...held.keys()],
    destroy() { cancel(); listeners.forEach(remove => remove()); },
  };
}
