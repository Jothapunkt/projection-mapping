// Mapping modes: the ways a scene can be mapped, chosen in the config window ("Mapping mode") or
// with `pm mode set <id>`. The mode is part of the scene (saved in workspaces). Agents read it with
// `pm mode` before a run and follow that mode's recipe in AGENTS.md ("Mode: <id>").
//
// UMD without dependencies: `require()` in Node, a classic <script> in the renderer
// (globalThis.PMModes).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PMModes = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MODES = [
    {
      id: 'max-effort',
      label: 'Max effort (full 3D model)',
      summary: 'Model every object in 3D, get the projector pose roughly right, then refine every shape by eye on webcam images until it sits on the real object (calibration and the Gray-code scan as optional helpers). Most accurate and needed for 3D effects, but slow (an hour or more).',
    },
    {
      id: 'fast-agent',
      label: 'Fast agent (fixed budget)',
      summary: 'The 3D workflow with simple shapes and a fixed budget of time and look-and-fix rounds. The agent stops at the budget and hands the open points to you instead of looping.',
      budget: true,
    },
    {
      id: 'anchor',
      label: 'Anchor face (drag + measure)',
      summary: 'You drag four corners on the projector onto one real flat face (e.g. the front of a shelf) and type in its measured width and height: that gives the projector pose exactly, with true scale. A second face at another angle (side or top) also fixes the zoom. The agent then maps the rest relative to that anchor.',
    },
    {
      id: 'automap',
      label: 'Automap (one-shot 3D)',
      summary: 'One Gray-code scan builds the 3D model in code: webcam and projector poses from the scan itself, then floor, walls and objects are segmented and each object gets a fitted box or cylinder. The agent only names the objects and approves; a few minutes. Simple shapes only.',
    },
    {
      id: 'simple-2d',
      label: 'Simple 2D (planes, polygons, curves)',
      summary: 'The agent picks the faces that suit projection best (flat or gently curved, large, light, facing the projector) and draws a plane, curved plane or polygon on each, straight in projector pixels, judged by eye on the webcam. Everything else stays black. No 3D model, no projector pose; minutes. Not for effects that need depth.',
    },
    {
      id: 'projector-space',
      label: 'Projector space (2D, fast)',
      summary: 'One Gray-code scan, then the surfaces are found in the camera image and carried over to projector pixels: a pixel-exact outline per surface, content mapped onto it. No 3D model, no pose solving; about a minute. Not for effects that need depth (shadows, parallax).',
    },
    {
      id: 'manual',
      label: 'Manual (drag on the projector)',
      summary: 'No automatic mapping: drag the corners (corner pin) or a mesh grid of the image directly on the projector until it sits on the objects. Seconds per fix, no camera needed. The warp also works as a final touch-up on top of every other mode.',
    },
  ];
  const DEFAULT_MODE = 'max-effort';
  const DEFAULT_BUDGET = { minutes: 15, rounds: 2 };

  const byId = (id) => MODES.find((m) => m.id === id) || null;
  /** AGENTS.md section an agent follows for this mode. */
  const recipe = (id) => `AGENTS.md, "Mode: ${id}"`;

  return { MODES, DEFAULT_MODE, DEFAULT_BUDGET, byId, recipe };
});
