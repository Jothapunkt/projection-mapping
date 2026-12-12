# Notes for Claude

Electron + three.js projection mapping app. Read README.md for units, coordinates and face names,
and docs/API.md for the HTTP API.

## Driving the app live (feedback loop)

The app runs on the user's own PC with a projector (second monitor) and a webcam. Talk to it with
the CLI from the repo root (it needs the app running; default API `http://127.0.0.1:7777`):

1. `node bin/pm.js state` to see the scene; `node bin/pm.js pattern on` to show the calibration pattern.
2. `node bin/pm.js capture --max-width 1280` saves `captures/webcam-*.jpg` (what the camera sees)
   and `captures/output-*.png` (what is being projected). Look at both images.
3. Compare where the projected outlines/labels land versus the real object edges in the webcam
   image. Change one thing at a time with small steps:
   - Whole image shifted or rotated: `nudge projector rotation.y=... rotation.x=... rotation.z=...`
   - Everything too big/small: `nudge projector fov=...` (or position.z)
   - Only one object off: `nudge <shapeId> position.x=...` / `rotation.y=...` / `size.x=...`
4. Capture again and repeat. `node bin/pm.js undo` reverts the last change.
5. `node bin/pm.js pattern off` when done.

Tips: `blackout on` gives a reference frame of the room without projection. Keep steps small
(0.2–1° rotation, 5 mm position). Rotation order is YXZ (yaw, pitch, roll), camera looks down −Z.

## Development

- `npm start` runs the app, `npm test` runs unit tests for the scene model.
- Headless check on Linux: `xvfb-run -a npx electron . --no-sandbox --ignore-gpu-blocklist
  --enable-unsafe-swiftshader --fake-webcam --data /tmp/pmdata`, then use the CLI.
- No bundler: renderer code is ES modules loaded with an import map from `node_modules/three`.
