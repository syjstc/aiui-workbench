import { HEAD_KEYS } from '../preview/keyboard-pose.mjs';

// Text entry keeps its own letters. Sliders, switches and buttons do not.
const typingFields = new Set(['text', 'number', 'search', 'email', 'password', 'url', 'tel', 'date', 'time', 'datetime-local', 'month', 'week']);

export function typing(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && typingFields.has(target.type);
}

// Head keys pressed while the canvas has no focus. A release is always
// forwarded so a key can never stay held inside the runtime; a press with a
// browser or system modifier belongs to the shortcut, not to the head.
export function forwardedHeadKey(event) {
  if (!HEAD_KEYS[event.code] || typing(event.target)) return null;
  if (event.type === 'keydown' && (event.ctrlKey || event.metaKey || event.altKey || event.isComposing)) return null;
  return { code: event.code, down: event.type === 'keydown', shift: !!event.shiftKey };
}
