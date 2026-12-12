# Notes for Claude

Electron + three.js projection mapping app. Read README.md for units, coordinates and face names,
and docs/API.md for the HTTP API.

## Driving the app live (feedback loop)

Follow **AGENTS.md**: the playbook for running, judging and refining the mapping with the CLI
(`node bin/pm.js`), including defaults like mapping every visible surface and choosing a dot color.
Keep AGENTS.md up to date when you change the API, CLI or calibration.

## Development

- `npm start` runs the app, `npm test` runs unit tests for the scene model.
- Headless check on Linux: `xvfb-run -a npx electron . --no-sandbox --ignore-gpu-blocklist
  --enable-unsafe-swiftshader --fake-webcam --data /tmp/pmdata`, then use the CLI.
  Use `--sim-camera` instead of `--fake-webcam` to test calibration end to end: the simulated webcam
  sees the scene lit by a hidden true projector (`GET /api/sim`); landmarks can be computed from it.
- Calibration code is in `src/main/calib/` (pure Node, unit tested with the simulated camera in
  `test/calibration.test.js`).
- No bundler: renderer code is ES modules loaded with an import map from `node_modules/three`.
