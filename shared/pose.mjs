export const POSE_AXES = [
  ['yaw', '左右转头', -180, 180],
  ['pitch', '抬头 / 低头', -89, 89],
  ['roll', '左右侧倾', -180, 180],
];
export const NEUTRAL_POSE = Object.freeze({ yaw: 0, pitch: 0, roll: 0 });
export const DEFAULT_MOUSE = Object.freeze({ enabled: true, sensitivity: 0.25 });
export const DEFAULT_MOTION = Object.freeze({ enabled: false, pattern: 'yaw', amplitude: 20, periodMs: 5000 });
// Degrees per second while a head key stays down. Keyboard head control is a
// continuous 3DoF input and never shares a key with the discrete temple keys.
export const DEFAULT_KEYBOARD = Object.freeze({ enabled: true, speed: 60 });

export function motionPose(origin, motion, elapsedMs) {
  const phase = elapsedMs / motion.periodMs * Math.PI * 2;
  const offset = Math.sin(phase) * motion.amplitude;
  return updatePose(origin, motion.pattern === 'orbit'
    ? { yaw: origin.yaw + offset, pitch: origin.pitch + Math.sin(phase * 2) * motion.amplitude * 0.5 }
    : { [motion.pattern]: origin[motion.pattern] + offset });
}

export function updatePose(pose, values) {
  const next = { ...pose };
  for (const [axis, , min, max] of POSE_AXES) {
    if (values[axis] === undefined) continue;
    if (!Number.isFinite(values[axis])) throw new Error('姿态必须是有限数字');
    next[axis] = Math.round(Math.max(min, Math.min(max, values[axis])) * 100) / 100;
  }
  return next;
}

export function dragPose(pose, dx, dy, sensitivity, rollOnly) {
  return updatePose(pose, rollOnly
    ? { roll: pose.roll + dx * sensitivity }
    : { yaw: pose.yaw + dx * sensitivity, pitch: pose.pitch - dy * sensitivity });
}

// Continuous turning from held keys. Yaw and pitch share one diagonal so two
// keys cannot turn faster than one; roll stays an independent axis.
export function turnPose(pose, intent, degrees) {
  const length = Math.hypot(intent.yaw || 0, intent.pitch || 0);
  const scale = length > 1 ? 1 / length : 1;
  return updatePose(pose, {
    yaw: pose.yaw + (intent.yaw || 0) * scale * degrees,
    pitch: pose.pitch + (intent.pitch || 0) * scale * degrees,
    roll: pose.roll + (intent.roll || 0) * degrees,
  });
}

const mul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];

// Wearer coordinates: +X right, +Y up, -Z forward. Positive controls mean
// turn right / look up / tilt right. Apply yaw, then local pitch and roll.
export function headQuaternion(pose) {
  const r = Math.PI / 360, yaw = -pose.yaw * r, pitch = pose.pitch * r, roll = -pose.roll * r;
  return mul(mul([0, Math.sin(yaw), 0, Math.cos(yaw)], [Math.sin(pitch), 0, 0, Math.cos(pitch)]),
    [0, 0, Math.sin(roll), Math.cos(roll)]);
}

// Android TYPE_ROTATION_VECTOR maps device coordinates into a Z-up world.
// Keep the mounting basis at the boundary; the head and SDK use the same pose.
export function poseQuaternion(pose) {
  return mul([Math.SQRT1_2, 0, 0, Math.SQRT1_2], headQuaternion(pose));
}

export function rotateHeadVector([x,y,z], quaternion) {
  const [qx,qy,qz,qw] = quaternion;
  const tx=2*(qy*z-qz*y),ty=2*(qz*x-qx*z),tz=2*(qx*y-qy*x);
  return [x+qw*tx+qy*tz-qz*ty,y+qw*ty+qz*tx-qx*tz,z+qw*tz+qx*ty-qy*tx];
}
