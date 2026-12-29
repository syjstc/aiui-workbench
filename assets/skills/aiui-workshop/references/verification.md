# Common verification workflows

Reuse the project's context and revision, and the evidence already returned. Read logs incrementally with `afterSequence`; request screenshots only to inspect a visual result. A passing static check or healthy runtime does not prove behavior.

## Temple input and menu navigation

Read the project's AGENTS.md and its discrete-input reference. One physical swipe performs at most one discrete operation. Use `aiui_preview_test` steps to cover a long swipe, repeated keyup-only aliases, a second swipe after silence, reversal, page changes and back. Keep original event times; callback delays caused by drawing are not separate gestures. Assert the application's selected item/page with fresh logs or state, not just absence of errors. Report worn gestures as pending until tested on glasses.

## 3DoF

Simulator controls use wearer directions: positive yaw turns right, positive pitch looks up, positive roll tilts right. The ghost head is viewed from behind the wearer. SDK quaternions are `[x,y,z,w]`, in the Android Z-up world; the level simulator basis is a 90° X rotation. This is a simulator mounting convention, not proof that every glasses host uses the same mounting axes.

Test each axis both ways, reset, and a combined rotation through `pose`, `pose_stream` and `pose_motion`. Assert the app's gaze/view behavior, not only the slider numbers. Stationary world objects move opposite to the view when the wearer turns. Do not fix an application's inverse camera transform by reversing simulator sensor axes. Confirm actual device directions with a worn left/right, up/down and tilt check before claiming hardware parity.

## IMU values and replay

The simulator's IMU tab shows each channel's subscriptions and delivered samples. Use `imu_set` to supply fixed values or set a channel to `null` to restore automatic values. The automatic accelerometer includes gravity in device coordinates, the automatic gyroscope is zero, and the magnetic field is synthetic. Use a timestamped trace when angle, acceleration and angular velocity must change together.

Load a local JSON file in the IMU tab or pass the same object to `imu_replay` through `aiui_preview_action` or `aiui_preview_test`:

```json
{"frames":[{"atMs":0,"orientation":[0.707107,0,0,0.707107],"accel":[0,9.81,0],"gyro":[0,0,0]},{"atMs":20,"accel":[0.4,9.81,0]}]}
```

`atMs` is a strictly increasing offset in milliseconds. Supply device-axis values for `accel` in m/s², `gyro` in rad/s and `magnetometer` in µT. Orientation is a unit `[x,y,z,w]` quaternion. During replay, only the supplied channels emit for each frame. The simulator keeps the relative timestamps, with event delivery subject to browser scheduling. Starting a replay returns immediately. Assert fresh application logs while it runs or wait for `imu.replay.status` to equal `finished`. On completion or `imu_stop` the simulator resumes manual or automatic values. Keep raw wearer recordings local and distinguish replay results from worn-device behavior.

## Camera and recording

Use `camera_fixture` with a known local image for repeatable frames. `camera_source=webcam` requires the computer's real permission and exposes computer-camera frames. Test denied permission and cleanup on hide/exit. Captured PNGs are preview frames, not the glasses' native photo modes. Record a bounded clip using `aiui_record_clip` or a preview test with `record=true`; report simulated rendering separately from glasses screen capture and worn optical footage.

## AI and device handoff

For temporary AI-assisted automation, read [simulator-ai.md](simulator-ai.md). Unsupported image input, speech/audio, hardware-only services or unavailable AI workers require an honest device-test handoff. Keep unrelated static and input tests moving. If the workflow supports it, use `verification={mode:"device",reason:"<specific missing capability and device test plan>"}` on the same workflow. Do not claim a feature passed because a canned response or text-only substitute was returned.

## Temporary device tests

1. Record the device serial and inventory before installing. Use `aiui_glasses_aiui_apps` with `includeCatalog=false` for development AIX and `aiui_glasses_apps` for APK. Give each temporary probe an unused Agent ID or package name. Record the exact IDs, install receipts, versions, available checksums and paths you create. Never overwrite the main build for a disposable test.
2. On success, failure or cancellation, save measurements and evidence locally. Stop only your own test instances and wait for outstanding writes. Check for partial installs even when a job failed. Recheck the same device and identity against your records. Never infer ownership from a label or a list difference alone. Preserve user trials, pre-existing installs, saves, other sessions and anything still in use.
3. Follow explicit user authorization, including an existing cleanup instruction for this scope. For a verified, removable development AIX, use `aiui_glasses_aiui_uninstall` with matching `agentId` and `confirmAgentId` and the temporary project's `projectId` when available. For a new probe APK use `aiui_glasses_app_action` with `action=uninstall` and matching `packageName` and `confirmPackage`. Never clear app data. Remove only your own exact temporary file paths. Detach disposable Workshop projects after preserving results, keeping the source.
4. Wait for jobs with `aiui_job_wait`. Re-list packages and files on the same glasses and confirm absence before reporting cleanup. If offline, unauthorized, replaced, in use or ambiguous, leave the item alone and report its ID or path and reason. Recheck ownership before retrying on reconnect.

## Recover without losing the project

Read the returned diagnostic and recovery owner. Fix AI-owned source/runtime failures and rerun current evidence; describe the exact device connection/authorization step for user-owned blockers. Resume the same project and workflow. Source or toolchain changes invalidate earlier tests/builds. Do not reinstall tools merely because the connection is slow, or mark a diagnostic resolved before verification.
