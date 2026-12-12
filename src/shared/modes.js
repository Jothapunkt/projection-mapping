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
      summary: 'Model every object in 3D, calibrate the projector pose, measure with the Gray-code scan and refine every shape until it fits to millimeters. Most accurate and needed for 3D effects, but slow (an hour or more).',
    },
    {
      id: 'fast-agent',
      label: 'Fast agent (fixed budget)',
      summary: 'The 3D workflow with simple shapes and a fixed budget of time and refinement rounds. The agent stops at the budget and hands the open points to you instead of looping.',
      budget: true,
    },
  ];
  const DEFAULT_MODE = 'max-effort';
  const DEFAULT_BUDGET = { minutes: 15, rounds: 2 };

  const byId = (id) => MODES.find((m) => m.id === id) || null;
  /** AGENTS.md section an agent follows for this mode. */
  const recipe = (id) => `AGENTS.md, "Mode: ${id}"`;

  return { MODES, DEFAULT_MODE, DEFAULT_BUDGET, byId, recipe };
});
