# HTTP API

Base URL `http://127.0.0.1:7777` (change with `--port` / `--host`). JSON in, JSON out. If the app was
started with `--token`, send `Authorization: Bearer <token>` or `?token=<token>`.
`GET /api` lists every endpoint. Errors come back as `{ "error": "..." }` with a 4xx/5xx status.

## Mapping mode

How the scene is mapped: `max-effort` (full 3D model, default), `fast-agent` (the 3D workflow with a
time and round budget), `anchor`, `automap`, `simple-2d` (planes, curved planes and polygons drawn on
the faces that suit projection, see "Drawing 2D surfaces"), `projector-space` (2D surfaces from a scan,
see "Projector-space surfaces") or
`manual` (corner pin / mesh warp by hand, see "Touch-up"). Stored in the scene as `mapping: { mode, budget: { minutes, rounds } }`,
so it is saved with workspaces. Agents read it before a run and follow AGENTS.md, "Mode: <id>".

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/mapping` | | `{ mode, label, summary, recipe, budget?, run?, modes: [{ id, label, summary }] }` |
| PATCH / PUT | `/api/mapping` | `{ mode?, budget?: { minutes, rounds } }` | the same (400 for an unknown mode) |
| POST | `/api/mapping/run` | `{ "action": "start" }` or `{ "action": "stop" }` | start: the same, with `run: { startedAt, elapsedMinutes, remainingMinutes, overBudget }`; stop: `{ stopped, elapsedMinutes }` |

`budget` is only reported for modes that have one. The run timer lives in the app (not saved).

## Anchor faces

Mode `anchor`. An anchor is a face of a cuboid shape whose real size was measured, plus four corners
in projector space that the user drags onto the real face. It is stored as a surface
(`id = <shape>-<face>`, `source.anchor = { shape, face }`, `corners` = TL, TR, BR, BL as seen from
outside the face; for `top` the top edge is the back edge). Corners are 0..1 of the output; the
outline follows them.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/anchors` | | `[{ id, shape, face, width, height, corners, visible, editing }]` |
| POST | `/api/anchors` | `{ shape ('anchor'), face ('front'), width, height, depth (0.02), bottom (0), x, z, name }`: a new cuboid when `shape` doesn't exist (front face only; its front face is at `z`, lower edge at `bottom`), else that face of an existing cuboid (width/height update its size) | anchor; `settings.surfaceEdit` is set to it |
| POST | `/api/anchors/edit` | `{ id }` or `{ id: null }` | edit that anchor's corners on the projector / stop |
| POST | `/api/anchors/solve` | `{ fix (default ['lensShift.x']), apply (true), hide (true) }` | `/api/solve` result for the projector + `{ anchors, maxErrorPxPerAnchor, warnings }`. One face (4 points): pose only; 2+ faces: fov and vertical lens shift too |
| POST | `/api/anchors/camera` | `{ cameraFov, apply (true) }` | webcam pose from the last scan: scan pixels inside an anchor are projector rays meeting the face's plane |

## Automap

One-shot 3D model from a Gray-code scan (mode `automap`). Poses come from the existing calibration,
or are self-calibrated from the scan (`self`, or automatically when the webcam has no pose): the
essential matrix between webcam and projector with the webcam's field of view known (lens calibration
or `cameraFov`), the projector's fov and vertical lens shift refined, and the scale from
`projectorHeight` (default: the projector's y in the scene) or `cameraHeight`. The world then has the
floor at y = 0, z pointing back toward the projector and the origin under the objects.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | `/api/automap` | `{ self, scan, projectorHeight, cameraHeight, cameraFov, step (2), camera }` | `{ source: 'scan' \| 'calibration', poses: { camera, projector }, selfCalibration?: { errorPx, inlierFraction, scaleFrom }, points, objects: [{ id, label, shape, points, rmsMm, alternative, notes, webcam: {x, y} }], walls: [{ id, label, shape, points }], warnings, seconds }` |
| GET | `/api/automap` | | the last proposal |
| GET | `/api/automap/image?maxWidth=` | | PNG: webcam image with objects colored and numbered, walls blue, floor gray |
| POST | `/api/automap/apply` | `{ names: { obj1: 'Books' }, ids: { obj1: 'books' }, drop: ['obj3'], types: { obj2: 'cylinder' }, keep, walls (true), refine (true) }` | `{ posesApplied, removed, added: [{ from, id, type }], refined: [{ id, beforeMm, afterMm, applied }], warnings }` |

Apply is one undo step (poses + shapes; old shapes are removed unless `keep`); refinement fits each
new object afterwards like `/api/fit`.

## Projector-space surfaces

2D regions of the projector image with their own content, drawn over the 3D shapes (and under the
touch-up warp). Stored as `surfaces: [{ id, name, visible, outline: [[x, y], ...], corners?:
[TL, TR, BR, BL], bend?: [x, y], face: {face content}, mask?, source? }]`, coordinates 0..1 across
and down the output. `corners` place the content (homography); without them it fills the outline's
bounding box. `bend` (needs `corners`) makes a curved plane: where the middle of the content goes; the
edges bow through it (a sideways bend bows the left and right edges, an up/down bend the top and
bottom ones) and the outline is computed from the corners and the bend (`bend: null` flattens it).
Parts of the outline outside the corners repeat the content, dimmed. `source` is how the surface was
found (camera centroid, bbox in camera pixels, area %, `planarRmsPx`). `settings.surfaceEdit` (a surface
id) shows its outline and corners on the projector for dragging.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/surfaces` | | surfaces |
| POST | `/api/surfaces` | surface or `{ surfaces: [...], replace }`; or `{ id, polygon: [[x, y], ...], imageWidth }` (camera pixels; needs a scan) | surfaces / `{ id, ... }` |
| GET / PATCH / DELETE | `/api/surfaces/:id` | PATCH: partial surface (`id` renames; `corners: null` removes them) | surface |
| DELETE | `/api/surfaces?ids=a,b` | no ids = all | `{ removed }` |
| POST | `/api/surfaces/detect` | `{ replace (true), color (0 = off), minArea (0.004), crease (0.22), depthJump (0.6), step, maxSurfaces (40), image }` | `{ surfaces: [summary], seconds, image? (base64 PNG) }` |
| GET | `/api/surfaces/image?maxWidth=` | | PNG: camera image, detected surfaces colored and numbered in list order |
| POST | `/api/surfaces/at` | `{ x, y, imageWidth }` | summary of the detected surface at that camera pixel |
| POST | `/api/surfaces/merge` | `{ ids: [first, ...] }` | the first takes the union; the others are removed (one undo step) |

Detection, merging and `at` use the last scan and detection of this app session.

### Drawing 2D surfaces

For mode `simple-2d` (and anywhere else): draw planes, curved planes and polygons by hand.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/surfaces/draw` | `{ id?, kind: "quad" \| "curved" \| "polygon", points: [[x, y], ...], bend?: [x, y], units: "px" (projector pixels, default) \| "uv" (0..1) \| "camera" (webcam pixels through the last scan, with `imageWidth`), name?, face?, mask? }` | the surface. quad / curved: 4 points TL, TR, BR, BL (outline = content corners); curved without `bend` starts flat |
| POST | `/api/surfaces/:id/move` | `{ moves: [{ point: 3 \| "p3" (outline) \| "tl" \| "tr" \| "br" \| "bl" (corners) \| "bend" \| "all", dx, dy (projector px) \| x, y (projector px, absolute) }] }` | the surface; one undo step. Moving a plane's corner moves the outline point on it; a curved surface's bend follows its corners |

On the projector (`settings.surfaceEdit`): round points = outline, squares = content corners, pink =
bend point; Insert / Delete add and remove an outline point after / at the selected one.

## Touch-up (output warp)

A grid of control points that moves parts of the rendered image (corner pin for 1x1, mesh warp for
larger grids), applied after everything else. Stored as `warp: { enabled, cols, rows, points }` with
`(cols+1)*(rows+1)` points `[x, y]` row by row from the top left, in output coordinates 0..1 (point
(i, j) is where the image's grid corner (i/cols, j/rows) ends up); `null` = none. Calibration dots and
scans are drawn over the warp, so they measure the unwarped projector. `settings.warpEdit` shows the
points on the projector for dragging (mouse, arrow keys).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/warp` | | `{ warp, active, editing, output: { width, height } }` |
| PUT / PATCH | `/api/warp` | partial warp; `cols`/`rows` without `points` resamples the current warp onto the new grid | the same |
| DELETE | `/api/warp` | | removes it |
| POST | `/api/warp/reset` | `{ cols?, rows? }` | an undistorted grid |
| POST | `/api/warp/move` | `{ moves: [{ point: index \| [i, j] \| "tl" \| "tr" \| "bl" \| "br", dx, dy (output pixels) \| du, dv \| u, v }] }` | the same; one undo step |

## Reshape (draggable corners)

Every shape can be reshaped by moving the 8 corners of its bounding box (its "cage"); every vertex
follows the trilinear blend of the corner moves, so a cuboid's faces follow its corners exactly. Stored
as `shape.deform: { corners: [[dx, dy, dz] x 8] }` (meters, the shape's own axes; omitted when nothing
moved). Corner k = x + 2y + 4z with x 0 = left (−X) / 1 = right, y 0 = bottom / 1 = top, z 0 = back
(−Z) / 1 = front; names like `top-front-left`. Flat axes (a panel's Z) count as the middle of the box,
so a panel has 4 corners that move its front and back together. The reshaped shape is what the
projector shows, what the simulated camera sees, and what landmarks, ray casts and scans use.

`settings.shapeEdit` (a shape id, `null` = off) shows yellow dots on the corners in the config window's
3D view and "Through projector" view and on the projector itself; drag them with the mouse. A drag
keeps the dot's distance from the view's camera (on the projector: the corner lands exactly on the
pixel under the mouse). Keys: arrows = 1 px (Shift 10, Alt 0.2), PageUp / PageDown = 5 mm away from /
toward the camera (Shift 2 cm, Alt 1 mm), Tab = next dot, R = reset that corner, Esc = done. Every window
follows a drag live; one drag is one undo step. Not saved with the workspace (the reshape is).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/shapes/:id/cage` | | `{ id, editing, reshaped, output, corners: [{ index, name, moved {x,y,z}, world {x,y,z}, projector {x,y} \| null }] }` (projector = output pixels before the touch-up warp) |
| POST | `/api/shapes/:id/reshape` | `{ edit?: bool, moves?: [{ corner, dx, dy, dz }` (meters, shape axes) `\| { corner, px, py }` (projector pixels, depth kept) `\| { corner, x, y, z }` (world position) `\| { corner, reset: true }], reset?: true, deform?: {...} \| null }`; `corner` = index, name, part of a name (`top` = 4 corners) or `all` | the cage; one undo step |

`PATCH /api/shapes/:id` with `{ deform: {...} }` or `{ deform: null }` works too.

Polygons and curved planes have edit points besides the corners: a polygon's vertices `v0, v1, ...`
(shown instead of the corners; a drag or a `px`/`py` move keeps them in the polygon's plane; Insert /
Delete add or remove one) and a curved plane's `bend` point (pink, with its 4 corners). The cage then
also has `points: [{ name, kind: "vertex" | "bend", local, world, projector }]` (local = the stored
value before the reshape), and `moves` take these names as `corner`; they change `outline` / `bend`
instead of `deform`.

## Scene

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/state` | | whole scene |
| PUT | `/api/state` | whole scene | replaces it |
| PATCH | `/api/state` | partial scene (deep merge; `shapes` array replaces) | scene |
| POST | `/api/undo`, `/api/redo` | | `{ ok, state }`: the last change, whoever made it (see [Collaboration](#collaboration) for per-person undo) |
| GET | `/api/shapes` | | shapes |
| POST | `/api/shapes` | shape (`type`: `cuboid`, `cylinder`, `panel`, `sphere`, `wedge`, `lathe`, `extrusion`, `mesh`; other fields optional) | new shape |
| GET | `/api/shapes/:id/geometry` | | triangles, face areas and texture aspect, local and world bounds |
| GET | `/api/models/:name` | | model file in the media folder: vertices, triangles, uvs, bounds, size (model units) |
| GET / PATCH / DELETE | `/api/shapes/:id` | PATCH: partial shape, deep merged | shape |
| POST | `/api/shapes/:id/faces` | `{ "faces": "all" \| ["front","top"], "content": {face} }` | shape |
| GET / PATCH | `/api/projector` | partial projector | projector |
| POST | `/api/projector/look-at` | `{ x, y, z }` | projector (rotation updated, roll kept) |
| GET / PATCH | `/api/settings` | `{ testPattern, showEdges, blackout, dots, solo, background }` | settings (`solo`: shape or group id lit white, all else black; `null` = off) |
| GET / POST | `/api/groups` | POST `{ id, name, position, rotation, shapes: [ids] }` | groups / new group (listed shapes join and keep their world place) |
| GET / PATCH / DELETE | `/api/groups/:id` | PATCH: partial group; DELETE `?deleteShapes=1` | group (moving it moves its shapes) |
| POST | `/api/groups/:id/shapes` | `{ shapes: [ids] }` (`:id` = `none` to ungroup) | shapes join, keeping their world place |
| POST | `/api/templates/shelf` | `{ id, width, height, depth, cols, rows, thickness, back, position, rotation }` | `{ group, created }`: a shelf of cuboid boards as a group, one undo step |
| POST | `/api/batch` | `[ops]` or `{ "ops": [...], "calibrate": {options} }` | `{ applied, results, calibration?, state }` |

PATCH merges objects, so `{"position":{"x":0.1}}` changes only x. `null` removes a key (it then
falls back to its default).

### Scene model

```json
{
  "projector": {
    "position": { "x": 0, "y": 0.5, "z": 2 },
    "rotation": { "x": -8, "y": 0, "z": 0 },
    "fov": 30,
    "lensShift": { "x": 0, "y": 0 },
    "near": 0.05, "far": 100
  },
  "settings": { "testPattern": false, "showEdges": false, "blackout": false, "background": "#000000" },
  "shapes": [
    {
      "id": "box1", "name": "Box", "type": "cuboid", "visible": true,
      "position": { "x": -0.3, "y": 0.15, "z": 0 },
      "rotation": { "x": 0, "y": 20, "z": 0 },
      "size": { "x": 0.3, "y": 0.3, "z": 0.3 },
      "faces": {
        "front": { "kind": "media", "media": "cat.gif", "fit": "cover", "color": "#ff0000", "rotation": 0, "brightness": 1 },
        "right": { "kind": "html", "html": "clock", "fit": "cover", "region": { "x": 0, "y": 0, "width": 0.5, "height": 1 } },
        "top": { "kind": "color", "color": "#00ff00" },
        "back": { "kind": "off" }
      }
    },
    { "id": "cyl1", "type": "cylinder", "radius": 0.12, "height": 0.4, "segments": 64, "faces": { "side": {}, "top": {}, "bottom": {} } }
  ],
  "html": [{ "id": "clock", "kind": "url", "url": "http://localhost:3000/clock", "width": 1280, "height": 720, "fps": 30 }]
}
```

Shape `type` can also be `panel`: a flat rectangle (`size.x`, `size.y`) with one face, `front` (+Z).

More detailed shapes (see README.md, "Shapes", for faces):

```json
{ "type": "cuboid", "size": { "x": 0.3, "y": 0.2, "z": 0.2 }, "bevel": 0.02 }
{ "type": "cylinder", "radius": 0.12, "radiusTop": 0.08, "height": 0.25 }
{ "type": "sphere", "radius": 0.1, "segments": 48 }
{ "type": "wedge", "size": { "x": 0.4, "y": 0.1, "z": 0.3 } }
{ "type": "lathe", "profile": [[0, 0], [0.05, 0], [0.08, 0.1], [0.03, 0.25], [0.04, 0.3]], "segments": 64 }
{ "type": "extrusion", "outline": [[-0.1, 0], [0.1, 0], [0, 0.15]], "depth": 0.02 }
{ "type": "mesh", "model": "vase.stl", "scale": 0.001, "anchor": "bottom" }
```

`profile` and `outline` also accept `[{ "r", "y" }]` / `[{ "x", "y" }]`. `radiusTop: null` makes a
cylinder straight again, `bevel: 0` a sharp box. Any shape may have `points: { name: [x, y, z] }`
(own coordinates) that become landmarks `<id>:<name>`.
Any shape can have `"group": "<group id>"` (its position/rotation are then relative to the group) and
`"mask": true` (always black, but hides what is behind it, like an occluder). The scene has a
`groups` array: `[{ id, name, position, rotation }]`.

Units: meters and degrees; Y up; rotation order YXZ. Projector `fov` is vertical; `lensShift` is a
fraction of the image size. Face `kind`: `color`, `media` (falls back to `color` while loading or if
missing) or `off` (black). `fit`: `stretch`, `cover` (crop) or `contain` (letterbox).
`brightness` 0–1 scales the face. `rotation` rotates the image on the face.

### Batch

Many changes in one call. They are applied together as **one undo step**; if any operation fails,
nothing is applied and the error names the operation.

```json
{ "ops": [
  { "op": "add", "type": "cuboid", "id": "box2", "position": { "x": 0.5, "y": 0.1 }, "size": { "x": 0.2, "y": 0.2, "z": 0.2 } },
  { "op": "patch", "id": "box1", "rotation": { "y": 25 } },
  { "op": "nudge", "id": "cyl1", "values": { "position.x": 0.005, "rotation.y": -1 } },
  { "op": "nudge", "id": "projector", "values": { "rotation.x": -0.3 } },
  { "op": "faces", "id": "box1", "faces": ["front", "top"], "content": { "kind": "color", "color": "#ff0000" } },
  { "op": "remove", "id": "box3" },
  { "op": "projector", "fov": 31 },
  { "op": "settings", "testPattern": true },
  { "op": "calibration", "dots": { "cols": 32 } }
], "calibrate": { "apply": false } }
```

Group operations in batches: `{ "op": "group", "id", "shapes": [...], "position"? }`, `{ "op": "joinGroup", "id", "shapes" }`,
`{ "op": "leaveGroup", "shapes" }`, `{ "op": "removeGroup", "id", "deleteShapes"? }`. `patch` and `nudge` also work on group ids.

With `"calibrate"` the app measures right after applying (same options and result as
`POST /api/calibration/run`, default `apply: false`), so one call does "change, wait, capture, measure".

## Calibration

The app measures the projector by itself: it projects a coded grid of dots, finds every dot in the
webcam frames, and solves the projector pose and lens with a least-squares fit.

How it works:
1. **Dots.** A black frame, a white frame, all dots, then for every bit of the dot number one frame with
   the dots whose bit is 1 and one with the dots whose bit is 0 (24×14 dots = 9 bits = 21 frames). Each
   dot is found in the webcam image and identified by its on/off pattern. This is independent of surface
   color, and dots on walls or unmodeled objects are fine.
2. **Webcam pose.** Once per webcam position, mark at least 6 model corners in the webcam image
   (*landmarks*, e.g. `box1:top-front-left`). Use corners from at least two faces. Each click may
   snap to a nearby image corner (sub-pixel), found with the projector dark and white; a snap is kept
   only if it lowers the rms of the webcam solve, so corners of projected light are not taken.
3. **Solve.** Every dot seen on a modeled surface (or the floor y = 0) becomes a 3D point ↔ projector
   pixel pair. The projector is solved with RANSAC + Levenberg-Marquardt. Then the webcam and the projector
   are refined together, using all dots (also those on walls) and the landmarks.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/calibration` | | settings, landmarks, solved webcam pose, `last` result |
| PATCH | `/api/calibration` | `{ dots: { cols, rows, size, margin, color, background }, settleMs }` | calibration settings |
| POST | `/api/calibration/run` | options, see below | result, see below |
| GET | `/api/calibration/points` | | model points usable as landmarks (with predicted webcam pixels once the webcam pose is known) |
| GET | `/api/calibration/landmarks` | | `[{ point, u, v }]` (u, v = 0..1 across the frame) |
| POST | `/api/calibration/landmarks` | `{ "landmarks": [{ "point": "box1:top-front-left", "x": 412, "y": 233 }], "imageWidth": 1280 }` | landmarks (merged by point) |
| PUT | `/api/calibration/landmarks` | same | landmarks (replaced) |
| DELETE | `/api/calibration/landmarks` | `?points=a,b` (none = all) | landmarks left |
| GET | `/api/calibration/overlay` | `grid=100`, `maxWidth`, `crop=x,y,w,h`, `snap` | PNG: fresh webcam frame + landmarks + model wireframe from the solved webcam pose; grid labels are full-frame pixels |
| GET | `/api/calibration/debug` | | PNG of the last run: dots (green = used, orange = rejected, blue = not on the model, red = not decoded), landmarks, wireframe |

Landmark `x`/`y` are pixels in an image `imageWidth` × `imageHeight` wide (default: the full webcam
frame; height defaults to the webcam aspect ratio). The same convention holds for every endpoint that
takes webcam pixels (`/api/scan/lookup`, `/api/surfaces` polygons, `/api/surfaces/at`,
`/api/reconstruct/mesh` crops, `/api/solve` target `webcam`): full-frame pixels unless `imageWidth`
says otherwise. Points outside that image are rejected with 400. Point names: cuboid corners
`<id>:<top|bottom>-<front|back>-<left|right>` (front = the shape's +Z side, left = −X; for rounded
boxes these are the corners of the box before rounding), cylinders and cones
`<id>:<top|bottom>-<center|front|back|left|right>`, spheres `<id>:<top|bottom|front|back|left|right>`,
wedges `<id>:<bottom-front|bottom-back|top-back>-<left|right>`, lathes `<id>:<top|bottom>-center` and
`<id>:p<i>-<front|back|left|right>` (rim of profile point i), extrusions `<id>:<front|back>-<i>`
(outline point i; long smooth outlines only list real corners), meshes `<id>:<min|max>-<x|y|z>` (the
vertex furthest along that axis of the shape), plus any named `points` of a shape (`<id>:<name>`).
`GET /api/calibration/points` lists them all with world positions. The wireframe in the
debug images shows creases, borders and, for curved shapes, the silhouette seen from the camera.

Run options (all optional): `apply` (default `true`; `false` = measure only), `dots` (overrides),
`settleMs` (wait after each frame, default 400), `average` (frames averaged per pattern), `fix`
(e.g. `["fov", "lensShift"]` keeps those), `floor` (default `true`: use dots on the floor y = 0),
`snap` (`false` or a radius in px), `maxWidth` (webcam frame width used, default 1280), `fovRange`
(`[min, max]` vertical fov in degrees; default from `projector.throwRatio`), `focus` (`true` or
shape/group ids: a denser dot grid where the current projector pose sees those shapes, the normal grid
elsewhere), `boost` (default `true`: dots on modeled shapes that no camera decoded are projected again
alone with the exposure raised and 4x averaging), `boostGain` (exposure factor, default 4).

Set `projector.throwRatio` (`{ "min": 1.96, "max": 2.15 }`, distance ÷ image width, from the spec
sheet) and optionally `projector.model`, so the solver keeps the fov within what the lens can do.

Result (abridged):

```json
{
  "ok": true, "applied": true, "quality": "good",
  "projector": { "position": {...}, "rotation": {...}, "fov": 26.9, "lensShift": {...} },
  "change": { "position": { "x": 0.04, ... }, "rotation": {...}, "fov": -3.1, ... },
  "error": { "rms": 0.16, "median": 0.08, "max": 0.98, "unit": "projector px", "inliers": 104, "matched": 127 },
  "before": { "rms": 73.4, ... },
  "perSurface": { "box1:front": { "dots": 12, "inliers": 12, "rmsPx": 0.06, "beforeRmsPx": 70.1 }, "floor": {...} },
  "camera": { "position": {...}, "fov": 44.8, "error": { "rms": 1.5, "unit": "webcam px" }, "landmarks": [{ "point", "x", "y", "snappedPx", "errorPx" }],
              "snap": { "rmsClicked": 1.51, "rms": 1.23, "kept": ["..."], "rejected": ["..."], "none": ["..."] } },
  "dots": { "projected": 336, "detected": 335, "decoded": 307, "onModel": 127, "boosted": 12 },
  "focus": { "shapes": "all", "onShapes": 309, "elsewhere": 283, "density": 2.44 },
  "boost": { "dots": 16, "onShapes": 35, "average": 4, "exposure": { "main": 4 } },
  "warnings": [], "seconds": { "capture": 9.8, "total": 10.0 }
}
```

`quality` is `good` (≤ 1.5 px rms), `ok` (≤ 4 px) or `poor`. A shape surface with 8+ dots of which
most (4+) are rejected gets a warning: that shape is probably modeled in the wrong place or size. The
floor needs 12+ dots, mostly rejected. Dots lit at a grazing angle (over ~78° from the surface normal,
for the camera or the projector) are not used. Applying stores the
projector and the webcam pose as one undo step.

### Lens calibration

Once per camera, with a printed checkerboard moved around in front of it. Afterwards the camera's
frames are undistorted everywhere (calibration, scan, `GET /api/webcam`), and its fov is fixed to the
undistorted value in calibrations. Stored as `calibration.lens` (main) or `calibration.cameras[i].lens`:
`{ width, height, fx, fy, cx, cy, k1, k2, p1, p2, k3, rms, coverage, views, date }` (pixels of a
width x height frame, OpenCV's distortion model; other resolutions of the same aspect are scaled).

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/lens?camera=main` | | `{ camera, lens, distortion: { maxShiftPx }, fov, session: { board, views, coverage } }` |
| POST | `/api/lens/capture` | `{ camera, cols, rows (inner corners, default 9x6), square (default 25), count (views to add, default 1), interval (ms, 1200), timeout (s), image }` | `{ added, views, tries, coverage, board, frame, hint?, image? (base64 PNG) }` |
| POST | `/api/lens/solve` | `{ camera, apply (default true), tangential (true), k3 (false) }` | `{ applied, lens, model, perView, distortion, fov, warnings }`; applying moves the camera's landmarks into the undistorted image |
| POST | `/api/lens/reset` | `{ camera }` | drops the collected views |
| DELETE | `/api/lens?camera=main` | | removes the lens (landmarks are moved back) |
| POST | `/api/webcam/lock` | `{ lock: true \| false }` | locks exposure, white balance and focus of the main webcam until unlocked: `{ locked, locks?, reason? }` |

`GET /api/webcam?raw=1` returns a frame without undistortion.

### Cameras

The main webcam (id `main`, chosen in the config window) can be joined by more cameras: other webcam
devices (also virtual ones like DroidCam or Iris) or a phone/IP camera URL (MJPEG stream or JPEG
snapshot). Each camera has its own landmarks and solved pose. A calibration run captures every dot
frame on all cameras and solves the projector and all camera poses together.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/cameras` | | `[{ id, name, source, landmarks, solved }]` |
| POST | `/api/cameras` | `{ "id": "phone", "name": "Phone", "source": { "kind": "url", "url": "http://192.168.0.23:8080/video" } }` or `"source": { "kind": "device", "deviceId": "...", "label": "..." }` | camera |
| PATCH | `/api/cameras/:id` | `{ name?, source? }` | camera |
| DELETE | `/api/cameras/:id` | | `{ removed }` |
| GET | `/api/cameras/:id/size` | | `{ width, height }` of its frames |

Per-camera endpoints take `camera=<id>` (query) or `"camera": "<id>"` (body), default `main`:
`/api/webcam`, `/api/calibration/points`, `/landmarks` (all methods), `/overlay`, `/debug`,
`/suggest-color`, `/api/scan`, `/api/scan/lookup`, `/api/solve` (target `webcam`).
`POST /api/calibration/run` takes `"cameras": ["main", "phone"]`; by default it uses every camera
with 6+ landmarks (or a solved pose) and warns about the rest. The result then has
`cameras: [{ id, position, rotation, fov, error, landmarks, dots }]` (`camera` stays the main one), and
applying stores every camera pose in the same undo step as the projector.

`settings.dots: true` shows the dot grid by hand. Started with `--sim-camera`, the app replaces the webcam
with a simulated one (hidden true projector = current + `PM_SIM_OFFSET`); `GET /api/sim` returns the truth, including
`cameras` (extra cameras are simulated from preset positions).

## Projector image tools

### Drawing overlay

Rectangles, lines, grids, points and text in projector image coordinates (u, v = 0..1 across and
down the output), drawn over the scene without changing it, or instead of it (`mode: "replace"`).

| Method | Path | Body | |
|---|---|---|---|
| GET | `/api/overlay` | | `{ mode, background, items }` |
| POST | `/api/overlay` | `{ items: [...], mode?, background?, replace? }` or one item | adds items (`replace: true` drops earlier ones) |
| PUT | `/api/overlay` | same | replaces all items |
| DELETE | `/api/overlay` | | clears it |

Items: `{ type: "rect", u0, u1, v0, v1, color, fill, width }`, `{ type: "line", u0, v0, u1, v1, color, width }`,
`{ type: "grid", cols, rows, u0?, u1?, v0?, v1?, color, width }`, `{ type: "point", u, v, radius, color }`,
`{ type: "text", u, v, text, size, color }`. `width`/`radius`/`size` are in output pixels. Screenshots include the overlay.

### Gray-code scan

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/scan` | `{ skip, settleMs, maxWidth, checkLatency (true), report }` | `{ frames, webcam (decoded size), frame (full frame: what pixel coordinates refer to), decodedFraction, latencyMs, settleMs, lateFrames, exposureDriftPct, quality? (report: per frame { name, grabs, waitedMs, changedPct, expectedPct, crispPct, blurry }), warnings, seconds, ... }`; 422 with the reason when frames can't be captured |
| POST | `/api/scan/lookup` | `{ points: [{ x, y }], imageWidth, imageHeight, radius }` (full-frame pixels by default) | `{ image: { width, height, assumed }, points: [each point with projector: { x, y, u, v, samples, precisionPx } or null] }` |
| GET | `/api/scan/image` | `maxWidth` | PNG: red = projector x, green = projector y, black = not decoded |

Projects black, white and Gray-code stripes (column and row codes, each with its inverse, ~40 frames)
and decodes, for every webcam pixel, which projector pixel lights it. Stripes finer than the webcam can
resolve fall back to the coarser position (`precisionPx` says how coarse). The scan stays in memory
until the next scan or restart.

Capture is checked, because webcams deliver frames late (buffering) and drift in exposure:
- A flash test first (black, white, black) measures how long the webcam image takes to follow the
  projector (`latencyMs`). Without `settleMs` the wait per frame is set from it; a webcam image that
  doesn't change at all fails the scan right there.
- Every frame is compared with the previous one: a crisp frame must have changed about as much as the
  two patterns differ (computed in projector pixels), coarse stripes must come out crisp. A late frame
  is grabbed again with longer waits, then the pattern is shown again; if it still looks like the
  previous pattern the scan fails (422) instead of decoding garbage. Late frames are listed in
  `lateFrames`.
- The white frame is grabbed again at the end: `exposureDriftPct` (warning above 15%).

### Measuring shapes

With the webcam pose (landmarks) and the projector pose (calibration) known, each scanned webcam pixel
and its projector pixel are two rays that meet on the real surface. Triangulating them gives a point
cloud of everything the camera sees and the projector lights, accurate to about a projector pixel
(~2 mm at 2 m). The model is then compared with it, fitted to it, or replaced by it.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | `/api/reconstruct` | `{ step: 2, maxGap: 0.01, tolerance: 0.03 }` | points, `medianGapMm` (how well the rays meet; > 3 mm = poses off), `onFloor`, `unmodeled`, `shapes`, `warnings` |
| GET | `/api/reconstruct/deviation` | `shapes=a,b`, `tolerance` | `{ shapes: { id: { points, rmsMm, meanMm, p90Mm, overhang, beyond, inFront, hint } } }` against the current model |
| GET | `/api/reconstruct/image` | `maxWidth`, `crop`, `tolerance` | PNG heat map on the webcam frame (see below) with the model wireframe in white |
| GET | `/api/reconstruct/points` | `shape` | ASCII PLY of the points (all, or the shape's) |
| POST | `/api/fit` | `{ shape, params?: [...], profile?: N, apply: true, tolerance, margin }` | `{ applied, params, values, before, after, change }` |
| POST | `/api/reconstruct/mesh` | `{ shape \| crop: {x,y,width,height}, imageWidth?, id, smooth: 2, jump: 0.015, hide: true }` | `{ id, model, triangles, points, position, hidden }` |

- The cloud is computed once per `reconstruct` and kept: after changing shapes, `deviation` compares
  again without a new scan. After the projector or webcam pose changes (a calibration), run
  `reconstruct` again (the scan itself stays valid while nothing physically moves).
- Deviation per shape: `meanMm` = measured depth − model depth along the camera ray (+ = the real
  surface is behind the model). `overhang` = points where the model covers background (model too big
  or misplaced), `beyond` = unmodeled points within 3 cm of the shape (the object is bigger),
  `inFront` = something unmodeled in front of it. `hint` says it in words.
- Heat map colors: green within 3 mm, blue = real surface behind the model, yellow → red = in front,
  orange = unmodeled and in front of the model's background, magenta = not modeled, gray = floor.
- Fitting minimizes robust point-to-surface distances (Huber, 5 mm) of the shape's points (on it, or
  unmodeled within `margin`), plus a penalty for covering background the camera sees past the object.
  Default `params` per type: cuboid position, rotation.y, size (+ bevel if set); cylinder position,
  radius, height (+ radiusTop); sphere position, radius; wedge position, rotation.y, size; lathe
  position.x/z and the profile radii; extrusion position, rotation.y; mesh position, rotation.y,
  scale. Any numeric path works (`profile.3.0`, `rotation.x`, `bevel`). Applied only if the error
  drops; one undo step.
- `profile: N` (lathe or cylinder) measures the profile directly: it finds the axis around which the
  points are most symmetric and takes the median radius in N height slices. A cylinder becomes a lathe.
- `reconstruct/mesh` connects the shape's points along the webcam pixel grid (no triangles across depth
  jumps over `jump`), smooths them along the camera rays, saves `<id>.obj` in the media folder and adds
  a `mesh` shape. It only has the surface the camera sees and the projector lights, which is all the
  projector can reach from where it is. The original shape is hidden (`hide: false` keeps it).

`PM_SIM_SCENE=<file.json>` (with `--sim-camera`) makes the simulated camera see other shapes than the
model (`{ "shapes": [...] }`), to test measuring and fitting.

### Pose from points

`POST /api/solve` solves the projector (or the webcam) from known 3D points and where they appear in
its image:

```json
{ "target": "projector", "points": [
    { "point": "box1:top-front-left", "u": 0.31, "v": 0.42 },
    { "world": { "x": 0.5, "y": 0.77, "z": -0.1 }, "x": 512, "y": 140 } ],
  "fov": 21, "apply": true }
```

Projector `x`/`y` are output pixels, webcam ones pixels of an image `imageWidth` wide (default full
frame). The fov is fixed with `fov`, limited with `fovRange`, or by default limited by
`projector.throwRatio`. Fewer than 6 points: only the pose is solved. Returns the pose, the error per
point and which points agree. `target: "webcam"` stores the result as the webcam pose
(`calibration.camera`).

## Collaboration

Another copy of the app on the same network can join this one and edit its scene live (README,
"Collaboration"). The PC with the projector **hosts**. A **guest** edits the host's scene until it
leaves; its own scene is kept untouched.

On the local API (`pm collab ...`):

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/collab` | | `{ role: "off" \| "host" \| "guest", ... }`; host: `code`, `port`, `addresses`, `users`; guest: `host`, `url`, `me`, `users`, `connected` |
| POST | `/api/collab/host` | `{ code?, name?, person?, port? }` (code: 4–12 digits; random 6 when left out) | status |
| POST | `/api/collab/stop` | | status (every guest is disconnected) |
| DELETE | `/api/collab/users/:id` | id or name | `{ removed, name }` |
| GET | `/api/collab/hosts` | `?wait=ms` collects announcements first (up to 10000) | `[{ name, address, port, url, workspace, users }]` |
| POST | `/api/collab/join` | `{ address: "192.168.1.20[:7779]", code, name? }` | status |
| POST | `/api/collab/leave` | | status |
| POST | `/api/collab/call` | guest only: `{ method, args: [...] }`, a scene method on the host (`patchShape`, `addShape`, `setFaces`, `batch`, `undo`, ...) | `{ result }` |

On a guest, only `GET /api/state` (the host's scene), `/api/collab/*`, `/media/*` and `/photos/*`
(passed through from the host) work. Everything else answers 409: use the host's API, or
`/api/collab/call`.

Each person's changes are recorded under their name. `undo` / `redo` from a guest, and from the host's
config window while hosting, take back that person's own last change. If someone else changed any of
the same values (or removed the shape) since, the answer is `{ ok: false, conflict: "Anna changed
box1.position.x after you" }` and nothing changes. `POST /api/undo` on the host stays global: it undoes
the last change, whoever made it.

### Protocol between the apps

The host listens on `0.0.0.0:7779` (`--collab-port`) while hosting and announces itself every 2 s with
a UDP broadcast to port 7780: `{ "app": "projection-mapping", "v": 1, "id", "name", "port",
"workspace", "users" }`.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/collab/join` | `{ code, name }` | `{ token, user, users, host, rev, state, media, workspace, outputSize }`; 401 wrong code, 429 after 5 wrong codes in a minute |
| GET | `/collab/events` | | Server-Sent Events: `full { rev, state }` first, then `state { rev, changes, author }`, `presence [users]`, `media [files]`, `workspace {status}`, `toast "text"`, `ended { reason, message }` |
| GET | `/collab/state` | | `{ rev, state }` (a guest that sees a gap in `rev` fetches this) |
| POST | `/collab/call` | `{ method, args }` | `{ result }` |
| POST | `/collab/service` | `{ name, args }`: `calibrate`, `calibrationPoints`, `setLandmarks`, `removeLandmarks`, `lookAt`, `htmlReload`, `workspaceSave` | `{ result }` |
| POST | `/collab/presence` | `{ selection, view }` | |
| POST | `/collab/leave` | | |
| GET / POST | `/collab/media` | POST: raw bytes, `?name=` | list / saved file |
| GET / DELETE | `/collab/media/:name` | | file / `{ removed }` |
| GET | `/collab/photos/:id` | `?maxWidth=` | image |
| GET | `/collab/webcam` | `?camera=&maxWidth=&quality=` | JPEG of the host's webcam |

Everything except `join` needs `Authorization: Bearer <token>` (or `?token=`). A change is
`{ path, before, after }`. A path is a list of keys, where `{ "id": "box1" }` picks an element of a list
of objects with ids, and `{ "order": true }` is the order of that list (`src/main/collab/diff.js`).

## Workspaces

A workspace file (`.pmws`, JSON) holds the whole setup: shapes, projector (pose, lens, model, throw
ratio), calibration (dot settings, landmarks, webcam pose) and output settings. The live toggles
`testPattern`, `blackout` and `dots` are not saved and are left as they are when a workspace opens.
Media is referenced, not embedded: each used file is listed with a path relative to the workspace
file (absolute when that's impossible, e.g. another drive). The app keeps autosaving its live state
to `project.json` as before; the workspace is the named copy you save and open on purpose.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/workspace` | | `{ path, name, dirty, recent }` (`path` null = untitled) |
| POST | `/api/workspace/save` | `{ "path"?: "C:/shows/shelf.pmws", "copyMedia"?: true }` | status + `{ saved, media, photos, warnings }` |
| POST | `/api/workspace/open` | `{ "path": "..." }` or `{ "recent": 1 }` | status + `{ opened, imported, renamed, warnings }` |
| POST | `/api/workspace/new` | `{ "keepProjector"?: true }` | status (no shapes; projector and calibration kept by default) |
| GET / DELETE | `/api/workspace/recent` | | `[{ path, name, exists }]`, most recent first (max 10) / clears it |

- `save` without `path` saves the open workspace again (400 if it is untitled). A path without an
  extension gets `.pmws`; missing folders are created. `copyMedia` copies the used media into
  `<name>-media/` next to the file first, so the folder can be moved or shared as a whole.
- `open` replaces the scene as one undo step. Referenced media missing from the library is imported;
  if its name is taken by a different file it is imported under a new name (`renamed`) and the faces
  are updated. Media that can't be found is listed in `warnings`. Plain scene JSON (files written by
  older `pm save`) opens too.
- Paths are on the machine running the app; relative paths are resolved against the app's working
  folder (the CLI sends absolute paths).

File format:

```json
{
  "format": "projection-mapping-workspace", "version": 1, "savedAt": "2026-12-12T18:30:00.000Z",
  "scene": { "projector": {...}, "settings": {...}, "calibration": {...}, "shapes": [...] },
  "media": [{ "name": "fire.gif", "path": "shelf-media/fire.gif", "absolute": "C:/shows/shelf-media/fire.gif", "bytes": 81234 }],
  "photos": [{ "name": "photo-20261213-141502-a1b2c3.jpg", "path": "shelf-photos/photo-20261213-141502-a1b2c3.jpg", "bytes": 912345 }]
}
```

## Reference photos

Pictures the user takes for the agent with the phone camera page (Photo button), linked to what they
show, e.g. a measuring tape held against the anchor face. They are part of the scene (`state.photos`,
undoable) and travel with the workspace. The image files are kept in `<data>/photos/`.

Photo: `{ id: "p1", file, shape?, face?, surface?, note, reading, camera, takenAt, width, height }`.
Responses add `linkedTo` (in words, with the shape's size for cuboids) and `image` (its URL).
`note` is the user's text, `reading` is what an agent read from it (store it so nobody reads it twice).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/photos?shape=&face=&surface=` | | photos, oldest first (filters optional) |
| GET | `/api/photos/targets` | | what a photo can be linked to: `{ default, anchors, shapes, surfaces }` |
| POST | `/api/photos` | raw JPEG/PNG/WebP with `?shape=&face=&surface=&note=&camera=` | the new photo |
| POST | `/api/photos` | `{ "data": "<base64>" \| "path": "C:/x.jpg", shape?, face?, surface?, note? }` | the new photo |
| POST | `/api/photos` | `{ "camera": "phone:<name>" \| "main" \| "<camera id>", shape?, face?, surface?, note? }` | takes a frame with that camera |
| GET | `/api/photos/:id` | | the photo |
| GET | `/api/photos/:id/image?maxWidth=&crop=x,y,w,h&format=jpeg\|png` | | the image (original file without options) |
| PATCH | `/api/photos/:id` | `{ note?, reading?, shape?, face?, surface? }` (null removes a link part) | the photo |
| DELETE | `/api/photos/:id[,id...]` | | `{ removed }` (the file stays, so undo works) |

Without `shape` and `surface` a new photo is linked to `/api/photos/targets`' `default`: the anchor
face shown for dragging (`settings.surfaceEdit`), else the shape being reshaped (`settings.shapeEdit`).
An empty `shape=` means "not linked". The config window shows thumbnails at `/photos/<id>?maxWidth=240`
(no token, like `/media/`).

The phone page uses its own endpoints on the phone server (`https://<pc>:7778/cam/<key>/targets` and
`.../photo`, same body as the raw upload above, `camera=<phone name>`).

Workspaces: saving copies the photos into `<name>-photos/` next to the file and lists them as
`"photos": [{ "name", "path", "bytes" }]`; opening imports them (under a new name if a different file
has the same name, reported in `photosRenamed`).

## HTML on faces

Any web page can be the content of a face: a URL, an HTML file, or inline markup. Pages run live
(animations, scripts, canvas, WebGL, video) in hidden offscreen browser windows; every painted frame
becomes the texture of the faces that show it. One page per **source**, shared by all faces using it.
Sources that are not on screen (hidden shape, mask, test pattern, solo, blackout) stop painting but keep
running their scripts. A source starts the first time it is shown.

A source in the scene (`state.html`, saved in workspaces):

```json
{ "id": "clock", "name": "", "kind": "url", "url": "http://localhost:3000/clock",
  "width": 1280, "height": 720, "fps": 30, "zoom": 1, "transparent": false, "audio": false }
```

- Exactly one of `url` (http, https or file), `file` (an `.html` file: absolute path, or a name in the
  media folder, which workspaces copy like media) or `markup` (inline HTML; relative links such as
  `<img src="logo.png">` load from the media folder).
- `width` × `height`: page size in CSS pixels = texture pixels (16–4096). `fps` (1–60): highest paint
  rate; static pages only paint when something changes. `zoom` scales the page content.
- `transparent`: transparent page background; the face's `color` shows through (premultiplied alpha).
- `audio`: play the page's sound (muted by default).

A face shows a source with `{ "kind": "html", "html": "clock", "fit": "cover", "rotation": 0 }`.
`fit`, `rotation` and `brightness` work as for media; `color` is shown until the first frame arrives
and through transparent parts. Any face (media too) can show only part of its image with
`"region": { "x": 0.5, "y": 0, "width": 0.5, "height": 1 }` (fractions of the image from its top left),
so one wide page can wrap around several faces of an object.

### Prebuilt widgets

A source with `"kind": "widget"` runs one of the app's prebuilt widgets (`src/widgets/`): small
animated canvas pages made for projection (dark background, no network). They lay themselves out from
the page size, and the page takes the aspect of the face it is shown on (the first one, if several),
with `resolution` pixels on its long side, so faces of any shape get an undistorted picture.

```json
{ "id": "w-box1-front", "kind": "widget", "widget": "advent",
  "options": { "candles": "red", "wreath": true, "numbers": true, "lit": "auto", "date": "", "background": "#000000" },
  "autosize": true, "resolution": 1024, "fps": 30, "transparent": false, ... }
```

- `GET /api/widgets` lists the widgets: `{ id, name, category, description, options: [{ key, label,
  type, default, min, max, step, choices }] }`; `GET /api/widgets/:id` one of them. Option types: color,
  number, choice, bool, text, date (`YYYY-MM-DD`, empty = today).
- `PATCH /api/html/:id` with `{ "widget": "clock", "options": { "style": "digital" }, "on": { "box1": ["front"] } }`
  creates or changes one. Options are merged (`null` resets one to its default); unknown options or
  bad values are a 400. Switching to another widget starts from its defaults. `on` also takes
  `"surface:<id>": true` for projector-space surfaces (any source kind).
- `autosize: false` keeps `width` × `height` instead. `transparent: true` leaves the background
  transparent so the face color shows through.
- `GET /api/html/:id` reports the page size actually used. Widgets: clock, starfield, aquarium,
  lavalamp, ticker, fireworks; Christmas: advent (one more candle each Advent Sunday, the 4th on the
  Sunday before Dec 25, all four through Jan 6), snowflakes, countdown, fireplace, tree, fairylights,
  lightframe (bulbs all around the face's edge), lightstrip and icicles (fill a long, thin face along
  its longer side; `edge` picks another side), greeting.
- Every option can also change live without a reload: `POST /api/html/:id/message` with
  `{ "options": { ... } }` (not saved in the source).

| Method | Path | |
|---|---|---|
| GET | `/api/html` | all sources with status: `on` (faces), `running`, `painting`, `loaded`, `paintFps`, `frameSize`, `title`, `pageUrl`, `error`, last `console` messages |
| GET | `/api/html/:id` | one source with status |
| PUT | `/api/html/:id` | create or replace: `{ url \| file \| markup, width, height, fps, zoom, transparent, audio, name, on }` (missing fields get defaults) |
| PATCH | `/api/html/:id` | create or change only the given fields; giving `url`, `file` or `markup` switches to it |
| DELETE | `/api/html/:id` | remove; faces that showed it go back to `kind: "color"` |
| DELETE | `/api/html` | remove all sources |
| POST | `/api/html/:id/message` | body = any JSON; the page gets a `message` event (`event.data`) |
| POST | `/api/html/:id/content` | `{ "html": "<b>42</b>", "selector": "#score" }` sets an element's `innerHTML` (default `body`) |
| POST | `/api/html/:id/eval` | `{ "code": "document.title" }` runs JavaScript in the page; returns `{ result }` (JSON values, promises awaited, 5 s limit) |
| POST | `/api/html/:id/input` | `{ "type": "click", "x": 100, "y": 50 }` (page pixels, or `u`/`v` 0..1). Types: `move`, `click`, `down`, `up` (`button`: left/middle/right), `scroll` (`dx`, `dy`), `key` (`key`: `"Enter"`, `"a"`, ...), `type` (`text`) |
| POST | `/api/html/:id/reload` | reload the page |
| GET | `/api/html/:id/frame` | the page's current frame as PNG (`?maxWidth=`, `?format=jpeg`) |

`on` in PUT/PATCH shows the source on faces in the same undo step: `{ "box1": ["front", "top"], "cyl1": "all" }`.
Batch ops: `{ "op": "html", "id": "clock", "url": "..." }` and `{ "op": "removeHtml", "id": "clock" }`.

**Live updates.** Changing a source (PUT/PATCH) is a scene change: undoable, saved, and the page
reloads when its url/file/markup changes. For frequent updates from another application use
`message`, `content` or `eval`, which don't touch the scene. The last `message` and each selector's
last `content` are delivered again after a reload. A page can also keep its own WebSocket / SSE
connection to your application.

```js
// In the page:
window.addEventListener('message', (e) => { document.getElementById('score').textContent = e.data.score; });
```
```sh
curl -X POST localhost:7777/api/html/scoreboard/message -H 'Content-Type: application/json' -d '{"score": 3}'
```

**Sandbox.** Pages run with Chromium's sandbox and context isolation, no Node.js and no preload, in
their own session (`persist:pm-html`: cookies and localStorage persist between runs, separate from the
app). Permission requests (camera, microphone, notifications, ...) are denied, popups are blocked, and
requests to the app's own API are blocked (`/media/` files are allowed). Remote pages can't read local
files. `eval`, `input` and the rest of the API are only reachable through the local API.

**Performance.** Each frame is copied from the page to the output window (only the changed rectangle
when it is small) and to the config preview at up to 10 fps. 1280×720 at 30 fps is fine on a normal
PC; lower `fps` or the size for many busy pages. Pages that are not shown cost only their scripts.

## Media

| Method | Path | |
|---|---|---|
| GET | `/api/media` | list `[{ name, type, bytes }]` |
| POST | `/api/media?name=cat.gif` | raw file bytes as body (add `&overwrite=1` to replace) |
| POST | `/api/media` | JSON `{ "path": "/abs/file.gif" }` (file on the app's machine) or `{ "name", "data": "<base64>" }` |
| DELETE | `/api/media/:name` | |
| GET | `/media/:name` | the file itself (no token needed) |

Supported: png, jpg, gif (animated), webp, bmp, svg, mp4, webm, mov. Faces refer to media by name.
HTML files (html, htm) for HTML sources can live here too (`/media/` serves them as plain text).
3D models for mesh shapes go in the same library: obj, stl, ply (ASCII or binary), glb (no Draco).
Workspaces save and copy them like media.

## Feedback loop

| Method | Path | Query | Returns |
|---|---|---|---|
| GET | `/api/webcam` | `format=jpeg\|png`, `quality=1-100`, `maxWidth=N`, `crop=x,y,w,h`, `diff=1` (projection on minus off), `gain`, `settle=ms` (wait first) | current webcam frame (JPEG by default) |
| GET | `/api/webcam/devices` | | `{ current, devices: [{ deviceId, label }] }` |
| POST | `/api/webcam` | `{ deviceId, width, height }` | switches camera, returns its settings |
| GET | `/api/phone` | | phone cameras: `{ enabled, urls, error, connected (count), phones: [{ id, deviceId, connected, state, mainWebcam, device, address, width, height, fps, mbps, codec, jitterBufferMs, connectedSeconds }] }`; a phone that is not connected also has `attempts`, `ice` (this app's view of the current or last failed attempt: `{ connectionState, iceConnectionState, local, remote, pairs }`, candidates as `{ protocol, address, port, type }`, pairs with `state`, `requestsSent`, `responsesReceived`), `phoneIce` (the same as seen by the phone on its previous attempt) and `hints` (likely causes, as sentences) |
| GET | `/api/screenshot` | `format=png\|jpeg`, `quality`, `maxWidth`, `crop=x,y,w,h` | a freshly rendered frame of the output window (PNG by default) |

The webcam runs in the config window, so that window must stay open (it can be minimized).

Phone cameras (WebRTC, see README) are the device ids `phone:<name>`, one per phone (the name is set on
the phone's page; lowercase letters, digits, `-`). `POST /api/webcam {"deviceId":"phone:iphone-k3f"}`
makes one the main webcam, `"source": { "kind": "device", "deviceId": "phone:iphone-k3f" }` adds it as
an extra camera. The plain id `phone` means the first connected phone. A second phone that connects with
a name already used by a connected phone at another address is refused. It is served on a separate HTTPS port (`--phone-port`, default 7778, all interfaces), with
only the page and its signaling endpoint behind a random key in the path.

## Displays

| Method | Path | |
|---|---|---|
| GET | `/api/displays` | monitors with `id`, `number`, `label`, `primary`, `output`, `bounds`, `pixels` |
| POST | `/api/output` | `{ "number": 2, "fullscreen": true }` or `{ "displayId": <id>, ... }` moves the output window; `{ "fullscreen": false }` alone just changes fullscreen |

Monitors are numbered 1, 2, 3 ... from left to right (then top to bottom), the same numbers the F1–F3 hotkeys use.

## Examples

```sh
curl -s localhost:7777/api/shapes
curl -s -X PATCH localhost:7777/api/shapes/box1 -H 'Content-Type: application/json' -d '{"rotation":{"y":30}}'
curl -s -X POST 'localhost:7777/api/media?name=fire.gif' --data-binary @fire.gif
curl -s -o cam.jpg 'localhost:7777/api/webcam?maxWidth=1280'
```
