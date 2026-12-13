# Agent playbook: running, judging and refining the mapping

For Claude and any other agent that drives this app. Keep this file up to date whenever the API,
the CLI or the calibration changes. README.md explains units, coordinates and face names, and
docs/API.md documents every endpoint.

The app runs on the user's PC with a projector (second monitor) and a webcam. Drive it with the CLI
from the repo root, `node bin/pm.js <command>` (written `pm` below; the app must be running, default
API `http://127.0.0.1:7777`). `pm help` lists everything.

## Mapping modes: read the mode first

The user chooses how a scene is mapped in the config window ("Mapping mode"), and the choice is saved
with the workspace. **Before every run, read it:**

```sh
pm mode            # mode, what it means, its recipe (section below), budget and run timer
```

Then follow only that mode's recipe below ("Mode: <id>"), not another one, even if you think another
would be better: say so to the user instead. Don't change the mode yourself unless the user asks
(`pm mode set <id>`). `pm mode list` lists all modes.

| Mode | When | Recipe |
|---|---|---|
| `max-effort` | The most accurate 3D model, needed for 3D effects; slow (an hour or more) | "Mode: max-effort" |
| `fast-agent` | The 3D workflow with simple shapes, a fixed time and round budget, then hand over | "Mode: fast-agent" |
| `anchor` | The user drags corners onto one measured flat face (shelf front): exact projector pose and scale; you map the rest relative to it | "Mode: anchor" |
| `automap` | One-shot 3D model computed from one scan (poses, floor, walls, a box or cylinder per object); you only name and approve; a few minutes | "Mode: automap" |
| `simple-2d` | You pick the faces that suit projection and draw a plane, curved plane or polygon on each in projector pixels, judged by eye; the rest stays black; minutes | "Mode: simple-2d" |
| `projector-space` | 2D mapping straight from one scan: surfaces as projector-pixel outlines, no 3D model; about a minute | "Mode: projector-space" |
| `manual` | The user aligns by hand on the projector (corner pin / mesh warp); you only help | "Mode: manual" |

The touch-up warp ("Touch-up" below) works on top of every mode: when a few centimeters are left at
the end, suggest that the user drags them into place instead of another measuring round.

**Check the camera first**: run `pm webcam lock on` so auto exposure doesn't change the image between
looks. Before anything that measures with the webcam (landmarks, `pm calibrate`, `pm scan`, automap,
projector-space), `pm lens` must say the lens is calibrated: uncorrected lens distortion bends
straight edges by many pixels near the image border, and that alone puts measured shapes centimeters
off. If it isn't, ask the user to do the one-time lens calibration ("Lens calibration" below; a person
holds a printed checkerboard). Judging by eye doesn't need it, since you compare projected edges with
real edges in the same image.

Start the run timer with `pm mode start` at the beginning and `pm mode stop` at the end; `pm mode`
then shows the time spent (and, with a budget, the time left).

## Principles

These hold in every mode, except where a mode's recipe says otherwise: the detail rules ("map every
surface", "model every object in detail") are for max-effort; the other modes say how much detail
they need.

- **Judge by eye, adjust by hand.** What counts is how the projection looks on the real objects, so
  look at it: webcam crops with the test pattern on or one shape soloed, `pm screenshot` (what the
  projector sends, the same as the config window's "Through projector" view) and the reference photos.
  Move what is off with the manual tools (projector nudges, shape nudges, reshape corners in projector
  pixels, warp points), then look again. "The visual loop" below says how. Measurements and solvers
  (`pm calibrate`, `pm scan`, `pm reconstruct`, `pm fit`, `pm automap`) are **optional helpers**: use
  them for a rough start or when you can't tell by eye what is wrong, and when they disagree with what
  you see, trust the image. In real runs, loops driven by the numbers took over an hour and were still
  visibly off.
- **Map every surface you can see.** Unless the user says otherwise, model each separate surface in
  the camera view as its own shape, down to individual items. On a bookshelf, every book is its own
  shape, and so is each shelf board. A desk with a monitor and a mug is a desk top, a monitor and a mug.
- **Model every object in detail, with the shape type that matches its real form.** A projection
  only lands where the model says the surface is, so a vase modeled as a cylinder spills light past its
  neck and leaves its belly dark. Don't approximate with boxes and cylinders when a better type exists
  (see "Choosing the shape type" below): rounded edges get a `bevel`, tapering things are cones /
  frustums, round things are spheres or lathe profiles, flat irregular things are extrusions, and
  anything complex is an imported model. Measure or estimate real dimensions (rim radius, neck height,
  edge radius) from the webcam images and reference photos rather than bounding boxes, and keep
  refining until the lit shape sits on the real object in a close-up crop (step 5). Only stop at a
  simpler model if the user asks for it or the object is too small to matter (smaller than ~2
  projector pixels of difference), and say so.
- **Check the reference photos before you ask the user for a measurement.** Run `pm photos` at the
  start of every run. The user takes them with the phone page's **Photo** button, e.g. a measuring
  tape held against the anchor face, and each is linked to a shape/face (see "Reference photos").
  Read the numbers from them instead of asking; ask only for what no photo shows.
- **Work in batches and keep images small.** Fix everything you saw in one look with one
  `pm batch <file>` or `pm do "..." "..."` call (one round trip, one undo step; `pm reshape <id> move`
  takes several corners at once), then look once. Look at crops of the objects you are judging
  (`--crop x,y,w,h`), not full frames over and over: one overview per round, then crops.
- **Pick a dot color that doesn't clash with the scene,** like a key color for a greenscreen. Run
  `pm dots suggest --apply` before the first calibration and whenever the scene changes. The same
  goes for the color you solo or outline shapes with when you look: it must stand out from the scene.
- **Change one thing at a time when you diagnose.** If you can't tell why something is off, change
  one thing, look at the same crop again and compare. Keep the images so you can compare rounds.

## The visual loop (all modes)

Every mode ends here, and in max-effort and fast-agent it is the main way to refine. One round:
look, decide what is off and why, fix it all in one call, look again.

**Look.**

- `pm pattern on` puts the labelled test pattern (face names, outlines) on the real objects: its
  edges must land on the real edges. `pm solo <shape|group>` lights one shape white and the rest
  black: light spilling past an edge, or a dark strip inside it, shows exactly where it is off.
  `pm solo off` ends it.
- `pm webcam --max-width 1280` once for an overview, then `pm webcam --crop x,y,w,h` (full-frame
  pixels) per object or group. `--diff` keeps only the projected light (projection on minus off),
  which reads well even on dark surfaces; `--gain 2` brightens it.
- `pm screenshot --crop ...` shows what the projector sends. Put it next to the webcam crop to tell
  which projected edge is which.
- `pm overlay line|point|grid ...` draws in projector u/v without changing the scene: "where does
  u = 0.42 land?" `pm overlay grid 16 9` once tells you how many webcam pixels one projector pixel is
  at each object, which turns an offset you see into a `px=` value. `pm overlay clear` afterwards.
- Reference photos (`pm photos`) show sizes and how an object looks head-on; a second camera
  (`--camera <id>`, e.g. a phone looking down) shows what the main webcam can't, like how deep
  things on top of a board stand.

**Decide.**

| You see | Likely cause | Fix |
|---|---|---|
| Everything shifted the same way | projector pose | `pm nudge projector rotation.y=0.2` (left/right), `rotation.x=-0.2` (up/down) |
| Near objects fit, far ones are off (or the other way round), or the image is too big/small everywhere | projector distance or fov | `pm nudge projector position.z=0.02`, `pm set projector fov=...` |
| Everything rotated a little | projector roll | `pm nudge projector rotation.z=0.3` |
| One object off, the rest fine | that shape's position, size or rotation | `pm nudge <id> position.x=0.005`, `pm set <id> size.y=0.21`, `pm nudge <id> rotation.y=1` |
| Several items shifted together (books on a shelf) | their group or the board under them | `pm nudge <group> position.x=0.005` |
| One corner or edge of a shape off, the rest fits | the real object is skewed or squashed | `pm reshape <id> move top-front-left px=-4 py=2` |
| Light past an edge | shape too big, or shifted toward that side | shrink, nudge or reshape that side |
| Dark strip along an edge | shape too small or shifted away | enlarge, nudge or reshape |
| Round object: light past the neck, belly dark | wrong form | change the profile radii or `radiusTop` |
| A few pixels left, spread over the image | nothing worth modeling | touch-up warp (`pm warp move ...`) |

**Fix, in this order**: the projector pose first (it moves everything), then shape positions and
sizes (groups first), then reshape corners, then the touch-up warp for what is left. Fixing a shape
to make up for a wrong projector pose makes every other shape worse.

- Step sizes: 0.1–1° for projector rotation, 5–20 mm for positions; halve the step when you
  overshoot. Rotation order is YXZ (yaw, pitch, roll), and the projector looks down −Z.
- Projector pixels are the most direct unit for what you see: `pm reshape <id> move <corner> px= py=`
  moves a corner by exactly the offset in the image and keeps its depth.
- The user can drag faster than you can describe: projector handles and nudge buttons in the
  Projector panel, reshape dots (`pm reshape <id> edit on`), warp points (`pm warp edit on`). For a
  fiddly corner, set that up and ask them.

**Done** when, in close-up crops, every edge you can see sits on its real edge within about 1–2
projector pixels, soloed shapes don't spill onto the background, and nothing you mapped is left dark.
Report what is still off, where and by roughly how much (in projector pixels or millimeters).

**Efficient rounds.** Per round one overview and a few crops of the worst objects, one batch of
fixes. If the same object is still off after two or three rounds, the cause is probably elsewhere
(the projector pose, a wrong shape type, the object under it): step back to the overview instead
of nudging it again.

## Mode: max-effort

The full 3D workflow: model every object in detail, get the projector pose roughly right, then refine
every shape by eye until it sits on its real object. No time limit; keep going until the "Done"
criteria of "The visual loop" hold.

### 1. Look at the scene once

`pm state` shows the model. `pm capture --max-width 1280` saves one webcam frame and one output
screenshot into `captures/`. List every object and surface you see, with rough sizes. Get real
measurements from the reference photos or the user when you can, since one measured size sets the
scale for everything.

Also set the projector model and its throw ratio (distance ÷ image width, from the spec sheet; a
range for zoom lenses). The calibration then keeps the fov within what the lens can do, which stops it
from drifting to nonsense like a projector 8 m away with a 7° lens:

```sh
pm set projector model="Acer P1120" throwRatio.min=1.96 throwRatio.max=2.15
```

### 2. Model the shapes in one batch

Write all shapes into one file and apply it:

```text
# shelf.txt: one CLI command per line (add / set / nudge / rm / face)
add cuboid id=shelf  position.x=0    position.y=0.40  position.z=0     size.x=0.80 size.y=0.02 size.z=0.25
add cuboid id=book1  position.x=-0.35 position.y=0.52 position.z=0.02  size.x=0.03 size.y=0.22 size.z=0.16
add cuboid id=book2  position.x=-0.31 position.y=0.51 position.z=0.02  size.x=0.04 size.y=0.20 size.z=0.15
add lathe id=vase position.x=0.30 position.y=0.41 profile=[[0,0],[0.04,0],[0.055,0.06],[0.03,0.17],[0.035,0.2]]
```

`pm batch shelf.txt`. Faster for furniture: `pm shelf shelf1 width=0.8 height=1.2 depth=0.3 rows=4 cols=1
position.x=...` builds the boards as one group. Then add the books inside it.

#### Choosing the shape type

| Real object | Shape | Example |
|---|---|---|
| Box, book, cabinet with sharp edges | `cuboid` | `add cuboid id=book1 size.x=0.03 size.y=0.22 size.z=0.16` |
| Box with rounded edges (speaker, phone, cushion, worn book) | `cuboid` + `bevel` (edge radius, m) | `add cuboid id=speaker size.x=0.2 size.y=0.3 size.z=0.18 bevel=0.015` |
| Can, candle, pipe | `cylinder` | `add cylinder id=can radius=0.033 height=0.115` |
| Lamp shade, bucket, flower pot, traffic cone | `cylinder` + `radiusTop` | `add cylinder id=pot radius=0.06 radiusTop=0.08 height=0.12` |
| Ball, globe, round lamp | `sphere` | `add sphere id=globe radius=0.15 position.y=0.15` |
| Ramp, roof, lectern, sloped stand | `wedge` | `add wedge id=stand size.x=0.3 size.y=0.1 size.z=0.25` |
| Vase, bottle, bowl, cup, glass, lamp base, anything turned | `lathe` | `add lathe id=vase profile=[[0,0],[0.05,0],[0.08,0.1],[0.035,0.24],[0.04,0.28]]` |
| Flat irregular object (sign, cut-out, picture frame, keyboard outline) | `extrusion` | `add extrusion id=sign outline=[[-0.1,0],[0.1,0],[0,0.15]] depth=0.01` |
| Anything else (figurine, chair, plant pot with handles) | `mesh` from a 3D model | `pm model add statue.stl id=statue scale=0.001 anchor=bottom` |
| Poster, screen, wall area | `panel` | `add panel id=poster size.x=0.42 size.y=0.59` |
| Flat face with an irregular outline (a cut-out, a slanted board end, a triangle of wall) | `polygon` | `add polygon id=gable outline=[[-0.3,0],[0.3,0],[0,0.25]]` |
| Front of a round column, a curved screen, a bent sheet | `curved` | `add curved id=column size.x=0.3 size.y=0.8 bend.z=0.05` |

- **Lathe profiles**: list `[radius, y]` from the bottom up, enough points to follow every bulge and
  neck (5–15 for a vase; more where the curve is tight). Read radii from the webcam silhouette at
  several heights, or ask the user to measure the widest and narrowest points. The shape's position is
  the profile's origin, so with y starting at 0, `position.y` is where it stands. A bowl or cup is an
  open profile that turns back inward for the inside wall (`[[0,0],[0.06,0],[0.08,0.07],[0.075,0.07],[0.055,0.005]]`).
- **Quoting**: point lists contain commas and brackets. In PowerShell put the whole argument in
  single quotes (`pm add lathe id=vase 'profile=[[0,0],[0.05,0]]'`), or use a batch file, where lines
  need no quoting.
- **Extrusion outlines**: `[x, y]` around the outline in the shape's XY plane; the front face is +Z.
- **Polygons** are flat extrusions without depth (one face, `front`). `pm reshape <id>` lists their
  vertices `v0, v1, ...`; `pm reshape <id> move v2 px=-3 py=1` moves one in projector pixels and keeps
  it in the polygon's plane. The user drags them with `pm reshape <id> edit on` (Insert / Delete add
  and remove a vertex).
- **Curved planes** are panels bent by one point: `bend` is where the middle of the plane moves
  (meters, shape axes). `bend.z` bulges it toward the front, curved around the vertical axis (the front
  of a standing column; `bendAxis=x` for a lying pipe); `bend.x` / `bend.y` bow the left/right or
  top/bottom edges. Its corners stay where `size` puts them, so fit the corners first (reshape), then
  the bend: `pm reshape <id> move bend px= py=` or the pink dot in `pm reshape <id> edit on`.
- **Models**: OBJ, STL, PLY or GLB (no Draco). Ask the user for a model if one exists (a manufacturer
  CAD file, a 3D print file, a phone scan). `pm model info <name>` tells the size in model units, so you
  can pick `scale` (0.001 for mm). `anchor=bottom` makes `position` the middle of its base.
- **Named points**: give any shape extra landmarks where it has a clear corner or mark:
  `set statue points.nose=[0,0.21,0.04]` adds `statue:nose`.
- `pm geometry <id>` prints triangles, face areas and world bounds; use it to check a shape's real
  extent before and after a change.
- `pm landmarks points` lists the landmark names of the new types (spheres: top/front/...;
  lathes: `p<i>-front` for profile point i; meshes: `min-x`... extreme vertices).

- **Groups.** Things that move together (a board made of 8 panels, a shelf and its books) go in a
  group: `pm group create board panel1 panel2 ...` (shapes keep their place). `pm nudge board
  position.x=0.01 rotation.y=1` moves all of them. Lines in batch files: `group create|join|leave|rm ...`.
- **Panels** (`add panel ... size.x= size.y=`) are flat, one-sided surfaces: posters, a TV, the front of
  a cabinet you don't need in 3D.
- **Masks.** `pm mask <id> on` makes a shape always black while it still hides what's behind it. Use it
  for objects in front that must not be lit (a lamp, a plant, a person's chair). JSON works too (`[{ "op": "add", ... }]`, see docs/API.md, "Batch"). `pm undo`
reverts the whole batch. Shape `position` is the center. Y is up, the floor (table top) is y = 0, and
+Z points toward the viewer.

### 3. A starting projector pose

Get the projector roughly right; the visual loop does the rest. Two ways:

- **By eye** (often quickest): `pm pattern on`, look at the webcam, and nudge the projector
  (`pm nudge projector rotation.y=... rotation.x=... position.z=...`, or ask the user to drag it with
  the Projector panel's handles) until the pattern sits on the biggest object. Then go to step 5.
- **Calibrate** (steps 3a and 4): landmarks once per webcam position, then `pm calibrate`. Try it
  once; if the result is `poor` or the pattern visibly doesn't sit on the objects, don't loop on it:
  fix the pose by eye instead.

### 3a. Webcam landmarks (once per webcam position)

Skip this if `pm landmarks` already lists 6 or more and the camera hasn't moved.

1. `pm landmarks overlay --grid 100` saves the webcam frame with a pixel grid. The grid labels are
   full-frame pixels.
2. Pick at least 6 clearly visible corners from at least two faces, ideally spread over several
   shapes and depths. `pm landmarks points` lists the names: `<id>:<top|bottom>-<front|back>-<left|right>`
   for cuboids (front = the shape's +Z side), `<id>:<top|bottom>-<center|front|back|left|right>` for
   cylinders.
3. `pm landmarks set box1:top-front-left=412,233 box1:top-front-right=530,240 ...`.
   **Pixel convention:** every command that takes webcam pixels (`landmarks set`, `lookup`,
   `surfaces at/add`, `scanmesh --crop`, `solve webcam`) reads them as **full-frame pixels** (the
   grid labels of `pm landmarks overlay --grid`, or `pm webcam` without `--max-width`). If you read
   them off a scaled image, pass `--image-width W` or simply `--image-width <that image file>`.
   Points outside the image are rejected, so a wrong scale fails instead of silently landing elsewhere.
   `pm webcam --max-width N` prints the saved size as a reminder. A crop shifts the origin: add the
   crop's x,y.
4. Snapping: at calibration each landmark may snap to a nearby image corner (found with the projector
   dark and with it white). A snap is only kept if it makes the landmarks fit one camera pose better;
   the printed `snap` line says how many were kept/rejected and the rms before/after. If a snap still
   looks wrong in the `--debug` image, use `--no-snap`. Precise clicks beat snapping: in a real run,
   unguarded snapping latched onto edges of projected light and made the webcam pose 3x worse.

### 4. Choose the dot color and calibrate

```sh
pm dots suggest --apply      # least conflicting dot color for this scene
pm calibrate                 # ~10 s of coded dots, then the projector pose, fov and lens shift are applied
```

Judge the printed result:

| Number | Good | What to do if not |
|---|---|---|
| `error` rms (projector px) | ≤ 1.5 (`quality` good), ≤ 4 ok | see the rows below |
| `before` | anything; it's the error before this run | |
| surface `inliers/dots` | most dots agree | a surface with many rejected dots, or a warning, means that shape is modeled in the wrong place, rotation or size |
| surface `beforeRmsPx` | similar for all surfaces | the surface that is much worse than the others is the one that's off |
| `webcam` rms (webcam px) | ≤ ~2 | the landmark with the biggest `errorPx` is wrong: fix it or `pm landmarks rm <name>` |
| `dots ... decoded` | most of the projected dots | try `--settle 800`, bigger dots `--size 0.35`, fewer dots `--cols 16 --rows 9`, another color, or lock the webcam exposure |
| `dots ... on the model` | 40 or more | `--focus` (denser dots on the shapes), more dots (`--cols 32 --rows 18`), more shapes and floor in the projection |
| few dots on one dark shape | most of its dots decoded | the `boost` pass handles this by default (see below); if it still has few, `--focus <id>` and `--boost-gain 8` |

**Dark surfaces and focus.** A black board reflects little light, so its dots get lost in the camera
noise and most of the fit comes from the wall. Two things help, both cheap:

- `--focus` (all shapes) or `--focus board,books` projects a denser grid only where the model has
  those shapes (using the current projector pose, so it needs an earlier rough calibration), plus the
  normal grid elsewhere. Expect 2-4x the dots on the shapes.
- The boost pass (on by default): dots on modeled shapes that no camera decoded are projected again,
  alone, with the webcam exposure raised (x4, `--boost-gain N`; manual exposure time, gain or exposure
  compensation, whichever the camera offers) and 4 frames averaged. The `boost` line shows what it did;
  `dots ... (N from the dark-surface pass)` how many it added. `--no-boost` skips it (saves ~30%).

Combine them for dark objects: `pm calibrate --focus`.

**Warnings.** A per-surface warning ("only N of M dots agree") means a shape is modeled wrong only when
the surface has many dots. Floor dots in front of objects are often lit at a grazing angle; those are
left out of the fit (incidence over ~78°), and the floor warning only appears with 12+ floor dots
mostly in disagreement. If it does, the shapes may not stand on y = 0, or use `--no-floor`.

`pm undo` reverts an applied calibration (projector and webcam pose together). Whatever the numbers
say, look at the result (`pm pattern on`, one webcam overview) before you go on.

### 5. Refine every shape by eye

Work through the objects with "The visual loop" (above), worst first: the projector pose until the
big surfaces fit, then each shape or group in a crop, then reshape corners. Curved and detailed shapes
are refined by their parameters: `set vase profile=[...]` with one radius changed,
`nudge pot radiusTop=0.005`, `nudge speaker bevel=0.003`. Sizes the camera can't see (the back of a
box) come from the reference photos or the user.

#### Optional: measure with the scan

When you can't tell by eye what is wrong (an object off along the view direction, a curved profile,
a box that looks right from the webcam but not from the projector), the Gray-code scan measures the
real surface. It needs a calibrated projector and webcam (step 4, error `ok` or better). The numbers
are hints for what to change; judge the result by eye again afterwards.

```sh
pm scan                      # ~20-40 s, once per camera position (repeat only if something moved)
pm reconstruct               # 3D points + deviation per shape (rms / mean / p90 mm, overhang, beyond, hint)
pm deviation --image captures/dev.png --max-width 1280   # only if the numbers are unclear
```

Check `rays meet within ... mm` first: above ~3 mm the poses are off, and so is every number after it
(recalibrate, or fix the landmarks). Then go through the shapes, worst first:

| Deviation says | Do |
|---|---|
| `meanMm` far from 0, small spread | position along the view (or size) is off: `pm fit <id>` |
| rms much larger than \|mean\| | rotation or form is off: `pm fit <id>`; if it stays high, the shape type is wrong |
| `overhang` high | the model covers background: too big or misplaced: `pm fit <id>` |
| `beyond` high | the object is bigger than the model or has parts the model lacks (a handle, a lid): enlarge, or add a shape for the part |
| `inFront` high / many `unmodeled` points | something in front or around is not modeled: add it (a mask if it must stay dark) |
| few points | the shape isn't lit or seen: check its position (pm solo), or measure it from another camera |

- `pm fit <id>` fits the type's default parameters (position, size, radius, rotation.y, profile
  radii ...) and applies the result only if the error drops (`pm undo` reverts). Choose parameters with
  `params=position.x,position.z,radius`; fix what you know from a real measurement by leaving it out.
  Sizes along directions the camera can't see (the back of a box) are not measured: keep them from
  the user's numbers.
- Vases, bottles, bowls, lamps: `pm fit <id> --profile 12` measures the whole profile (axis + radius
  per height slice). A cylinder is turned into a lathe. Use more slices for tall or detailed objects.
- If no shape type fits after fitting (rms stays > ~4 mm), replace the shape with the measured
  surface: `pm scanmesh <id>` saves a mesh of exactly what the camera sees and hides the old shape
  (`--keep` keeps it). Prefer a fitted primitive when one fits: it has clean faces for content and
  covers the parts the camera can't see. Use `--crop x,y,w,h id=new` for an object not modeled at all.
- rms ≤ 3 mm, |mean| ≤ 2 mm and little overhang / beyond usually means the shape fits; if it
  still looks off in a crop, trust the crop (stale scan, wrong pose, the camera can't see that side).
- `pm deviation` after every change (no new scan needed) and compare; `pm points file.ply --shape <id>`
  exports the points if you want to inspect them elsewhere.

Without a scan, the calibration's dots also hint at wrong shapes: a surface whose dots don't agree.
To get a number for a change, measure in the same call:

```sh
pm do "nudge book3 position.x=0.01" "set book4 size.y=0.21" --measure
```

`--measure` does not change the projector, so you see whether the shape change helped (compare that
surface's error). `pm measure --debug` draws the model's silhouette from the webcam's pose (magenta)
over the real object; a gap between the line and the object's edge shows where the form is still wrong.
`pm measure` checks the current mapping at any time without changing anything.

### 6. Final check, and more looking tools

One overview with `pm pattern on` and crops of anything doubtful; the touch-up warp for what is left;
`pm pattern off`, `pm save`. More ways to look:

- `pm calibrate --debug` (or `pm measure --debug`) saves the webcam frame with the dots (green used,
  orange rejected, blue not on the model, red not decoded), the landmarks (yellow, with a line from the
  click to the snapped corner) and the model wireframe from the solved webcam pose (magenta). A
  wireframe that doesn't sit on the real objects means wrong landmarks or wrong shapes.
- `pm capture --max-width 800` saves a webcam frame and the projector output together.

### Projector image tools

- `pm overlay rect|line|grid|point|text ...` draws in projector u/v (0..1) over the scene without
  changing it; `pm overlay clear` removes it. Use it to test "what lands where" instead of moving the
  projector or adding stand-in shapes. Add `--replace` to draw on black.
- `pm scan` (~20–40 s) maps every webcam pixel to the projector pixel that lights it.
  `pm lookup 412,233 530,240` then gives exact projector positions for spots in the webcam image.
  `pm scan image` shows the map. Rescan after the projector or webcam moves.
  The scan measures the webcam's latency first and checks every frame; it prints the latency, the
  wait per frame and late frames. If it fails ("did not change", "still looks like the previous
  pattern"), don't retry blindly: tell the user the reason it gives (webcam frozen or used by another
  app, projector not in view). A brightness drift warning means auto exposure: `pm webcam lock on`.
- `pm solve projector --points file.json` solves the pose from your own 3D ↔ projector pairs
  (e.g. measured corners plus `pm lookup` results, or u/v found with the overlay). `pm solve webcam`
  does the same for the webcam. Keep the fov limited (throw ratio, `--fov`, `--fov-range`), or a flat
  set of points lets it drift.

### Manual adjustments

These are the main tools, not a fallback: see "The visual loop". `pm nudge projector rotation.y=0.2`,
`pm nudge <id> position.x=0.005`, `pm reshape <id> move <corner> px= py=`, `pm warp move ...`. The
user can do the same in the config window (Projector panel: drag handles in the 3D view and nudge
buttons with a step); the 3D view also shows the estimated webcam poses, a quick check that the
cameras are where they really are.

## Mode: fast-agent

The same 3D tools as max-effort, with simple shapes, the visual loop and a **hard budget**: `pm mode`
shows it (default 15 minutes and 2 rounds; the user sets it in the config window). A round is one
pass of "The visual loop": look, fix in one batch, look. When the budget is used up, stop and report,
even if something is still off. A person fixes a 2 cm error by hand in seconds; an agent loop costs
an hour.

1. `pm mode start`, then `pm mode` (budget). Check the time with `pm mode` after every step.
2. **Look once**: `pm state`, `pm capture --max-width 1280`, `pm photos`. List the surfaces that will
   get content.
3. **Model in one batch** with the simplest type that covers each object (cuboid, cylinder, panel; a
   cone or bevel only when it's obvious). Skip objects smaller than a few centimeters and things the
   user didn't ask for. One `pm batch` file, sizes from the image, the photos or the user.
4. **Rough projector pose**: if `pm pattern on` already sits roughly on the objects, keep it.
   Otherwise nudge the projector by eye, or run `pm calibrate` once if 6+ landmarks exist and the
   camera hasn't moved (`pm dots suggest --apply` first). Don't loop on calibration.
5. **Rounds** (as many as the budget): one overview and crops of the worst objects, then one batch of
   fixes: projector first, then shapes and groups, then reshape corners.
6. **Verify once**: one `pm capture --max-width 1280` with `pm pattern on`.
7. **Stop and report** (also as soon as `pm mode` says the budget is used up): `pm save`,
   `pm mode stop`, then tell the user in a short table what is done (per shape: fits, or off by
   roughly how much and where) and what is still off, each with the next step for them: a measurement
   you need (e.g. "height of the vase"), a corner to drag (reshape dots or the touch-up warp), or
   switching to `max-effort` for that object.

Not allowed in this mode: more rounds than the budget, more than one overview and a handful of crops
per round, `pm fit --profile` and `pm scanmesh` (they belong to max-effort). `pm scan` + `pm fit` at
most once, and only if you can't see what is wrong.

## Mode: anchor

The user pins the projector to one real flat face by hand: four corners dragged on the projector onto
the face's real corners, plus its measured width and height. That gives the projector pose exactly,
with true scale and a fixed world frame, instead of an estimate from the webcam. A second face at
another angle (the side or the top of the same object) also fixes the projector's zoom (fov) and
vertical lens shift. You then map everything else relative to that anchor. The anchor is a cuboid
shape in the model, so it is mapped too.

Best anchor: the largest flat rectangular face, roughly facing the projector, with sharp corners
(shelf front, a box, a cabinet door). The front face stands on the floor unless given `--bottom`; the
world origin is the middle of its lower front edge.

1. `pm mode start`. `pm lens` (see "Mapping modes").
2. The measured width and height of the anchor face (and the object's depth, if a second face will
   be its side or top): first `pm photos` (and `pm photos get <id>` for each one that shows a tape on
   that object). Only what no photo shows, ask the user for, and suggest they take a photo of it
   ("drag the anchor, then tap Photo on the phone page while holding a tape against the face"). Don't
   guess them: they set the scale of everything.
3. `pm anchor add shelf --width 0.80 --height 1.80 --depth 0.30` (new cuboid `shelf`; `--bottom 0.4`
   if it doesn't stand on the floor). For an object already in the model:
   `pm anchor add <cuboid> --face front`. The face's corners appear on the projector as squares.
4. Tell the user: "Drag the four squares onto the real corners of the face (click one, then arrow
   keys for fine steps: Shift = 10 px, Alt = 0.2 px, Tab = next corner)." Wait until they say done.
   If the side or top is visible to the projector, add it the same way:
   `pm anchor add shelf --face right` (or `top`, `left`), and have them drag that one too.
5. `pm anchor solve`. It prints the pose and the worst corner per anchor. Below ~2 px is good; a
   bigger error means a corner is on the wrong spot or a measurement is off: `pm anchor edit <id>`,
   let the user fix it, solve again. With one face it keeps the fov: if the projector's throw ratio
   or zoom isn't set, add a second face.
6. Check it yourself: `pm pattern on` and a webcam crop of the anchor (its faces must sit exactly on
   the real object). If a corner is visibly off, `pm anchor edit <id>` and ask the user to fix it.
7. The rest of the scene, relative to the anchor (the projector pose is now fixed; don't change it):
   - `pm scan`, then `pm anchor camera` (webcam pose from the scan and the anchor faces; needs the lens
     calibration or `--camera-fov`). Then `pm automap` (it uses these poses), and
     `pm automap apply obj1=Name ... --keep --drop <the anchor object's number>` (`--keep` keeps the
     anchor; drop the automap object that is the anchor itself).
   - Or model by hand relative to the anchor: positions in meters from the origin at the anchor's
     lower front edge, sizes from the photos or the user.
   - Either way, refine the shapes by eye ("The visual loop"), but leave the projector alone: the
     anchor pins it. `pm reconstruct` / `pm fit` are optional helpers, as in max-effort step 5.
8. Faces/content, `pm pattern off`, `pm save`, `pm mode stop`; report the anchor, its corner errors and
   what was mapped.

If the projector moves, only step 4-5 again: `pm anchor edit <id>` and `pm anchor solve`.

## Mode: automap

The app builds the 3D model itself from one Gray-code scan; you don't model, calibrate or refine
shapes by hand. It finds the webcam and projector poses from the scan alone (no landmarks, no dot
calibration; or it uses the existing calibration when there is one), segments the point cloud into
floor, walls and objects, and fits a box or a cylinder to each object. You name the objects, drop
what shouldn't be mapped, and approve. Expect a few minutes and one image. Shapes are simple
primitives: for detailed shapes (curved profiles, scanned meshes) the user should pick max-effort.

1. `pm mode start`. `pm lens` (see "Mapping modes"). The self-calibration needs the webcam's field of
   view: from the lens calibration, or give it (`--camera-fov 62`). A wrong webcam fov gives wrong poses.
2. `pm automap --self --projector-height <m>` (scans if there is no scan yet, `--scan` to rescan).
   The scale comes from the projector's height above the floor (lens center): ask the user to measure
   it once, or use `--camera-height` for the webcam's. Without `--self` and with an existing
   calibration it uses that calibration's poses instead.
   It prints the poses (with `rays agree to X px`: below 0.5 px is good, above 1.5 px the poses are
   off), then one line per object (`obj1`, `obj2`, ..., with type, size, position, fit rms and the
   other primitive's rms) and per wall (`wall1`, ...), and notes such as "does not reach the floor".
3. Look once: `pm automap image captures/automap.png` (objects colored and numbered like the list,
   walls blue, floor gray). Decide in one go:
   - names: what each numbered object is;
   - drop what isn't a mapping target or is a mistake (people, cables, clutter): `--drop obj4,wall1`;
   - a wrong primitive: `--types obj2=cylinder` (or `=box`), when the other rms is close;
   - two objects merged into one (touching things) or one split: say so to the user; fix that one
     afterwards with `pm set`/`pm add` (or switch it to max-effort tools for that object only).
4. `pm automap apply obj1=Books obj2=Vase --drop obj3` (one undo step: the poses, and new shapes that
   replace all old ones; `--keep` keeps the old shapes). Each new shape is then fitted to the
   measurement (`fit a -> b mm`); `pm undo` reverts everything.
5. Look and fix by eye: `pm pattern on`, one overview, crops of the objects that look off; fix them
   with shape nudges and reshape corners ("The visual loop"), one or two rounds. Then faces/content as
   usual (`pm face ...`). Leftover centimeters: the touch-up warp ("Touch-up").
6. `pm pattern off`, `pm save`, `pm mode stop`, and report: objects with names and sizes, what was
   dropped, rays agreement, anything noted.

Hidden backs are guessed: a box's depth comes from what the webcam sees of its top; cylinders are
fitted from their visible side. Run `pm automap` again whenever the projector, the webcam or the
objects move (after the first apply the poses are calibrated, so later runs reuse them; add `--self`
when the projector or webcam moved).

## Mode: simple-2d

The simplest mapping: no 3D model, no projector pose, usually no scan. You choose the faces in the
scene that are **well suited for projection** and draw a 2D surface on each, straight in the
projector image: a plane (4 corners), a curved plane (4 corners and a bend point) or a polygon (any
number of points). Everything you don't draw stays black, so there is no light on anything else.
A few minutes; not for effects that need depth (say so and suggest max-effort if the user asks).

**Which faces to take.** Judge by eye from one webcam overview (and `pm photos`):

- Good: large, flat or gently and evenly curved, light or matte (white wall, cabinet front, box side,
  poster, lamp shade, the front of a column), facing the projector (not hit at a grazing angle), not
  covered by other things.
- Leave out (black): small items, very dark or shiny surfaces (glass, screens, metal), faces seen
  edge-on from the projector, fussy outlines (plants, cables, clutter), people's places, and anything
  the user says not to light.
- Fewer, bigger surfaces beat many small ones. Typically 3–10. A face partly covered by a thing in
  front: draw a polygon around the free part, or a black mask on top (`--mask`, drawn later = on top).
- Shape per face: straight edges and 4 corners → `plane`; a face whose edges look bowed from the
  projector (column, curved screen, lamp shade, a cylinder's front) → `curve`; anything else with
  straight edges (triangle, L-shape, a face cut by something in front) → `poly`.

**Recipe.**

1. `pm mode start`, `pm webcam lock on`, `pm photos`. 3D shapes the scene may already have are lit
   too: hide them (`pm set <id> visible=false`) unless the user wants them. The background must stay
   black (`pm set settings background=#000000` if someone changed it).
2. Look once: `pm pattern off`, `pm capture --max-width 1280` (webcam + what the projector sends).
   Decide the faces (list them to yourself with a name and kind).
3. Find where they are in projector pixels. Either:
   - **Fast, exact (optional):** `pm scan` once (20–40 s; needs a calibrated lens, see "Mapping
     modes"), then draw with webcam pixels read off the webcam image: `pm surfaces plane door
     412,80 610,86 606,400 410,396 --units camera --image-width captures/webcam.jpg`. The scan
     carries each point over to the exact projector pixel.
   - **By eye:** `pm overlay grid 16 9` and one webcam image tell which projector pixels land where;
     estimate the corners in projector pixels and draw: `pm surfaces plane door 700,120 980,130 975,600
     705,590` (default units: projector pixels; `pm surfaces points <id>` prints them back).
   Draw all of them in one go (a `pm do "surfaces plane ..." "surfaces curve ..." ...` call).
   - Curved: `pm surfaces curve lamp TL TR BR BL --bend x,y` (bend = where the middle of the face is,
     e.g. a column's front middle lower than its corners when the projector looks down on it).
   - Polygon: `pm surfaces poly gable 600,90 800,90 700,20` (points around the outline).
4. Look and fix (the visual loop, short): `pm pattern on` (each surface lit with its id and an arrow
   "up"), `pm webcam --crop ...` per surface. Light past a real edge or a dark strip inside it → move
   that point: `pm surfaces move door tl dx=-4 dy=2 br dx=3` (projector pixels; `all dx= dy=` moves the
   whole surface, `bend` the bend point; outline points of a polygon are `p0, p1, ...`). Two or three
   rounds; edges within 1–2 projector pixels is done. For fiddly ones let the user drag:
   `pm surfaces edit <id>` (on the projector: squares = corners, pink = bend, round = polygon points,
   Insert / Delete add and remove polygon points).
5. Content: `pm surfaces face door media snow.mp4 fit=cover`, `pm widget clock surface:door` or
   `pm surfaces face lamp html clock`, colors with `pm surfaces face s2 color #2040ff`. Content follows
   the corners (and the bend), so keep the corners on the real corners.
6. `pm pattern off`, final `pm capture`, `pm save`, `pm mode stop`. Report the surfaces (name, kind,
   content) and what you left black on purpose.

Things that move later: redraw only that surface. If the projector moves, everything moves the same
way: `pm surfaces move <id> all dx= dy=` per surface, or the touch-up warp for all at once.

## Mode: projector-space

No 3D model and no pose solving. One Gray-code scan tells which projector pixel lights each camera
pixel; the app finds the surfaces in the camera image (where that map jumps or bends) and carries each
one over to the projector as a pixel-exact outline. Content goes onto those outlines. Expect a few
minutes in total and two or three images to look at. It doesn't need landmarks or `pm calibrate`.
Not suitable for effects that need depth (light that wraps around an object, parallax, shadows): say
so and suggest max-effort if the user asks for those.

1. `pm mode start`. `pm lens` (see "Mapping modes": lens calibrated, exposure locked).
2. `pm scan` (20-40 s). Check `decoded` (most of the scene should be; if not: darker room, longer
   `--settle`, lock exposure).
3. `pm surfaces detect --image captures/surfaces.png`. It prints one line per surface (number, id,
   camera centroid and bbox, area, `planar` = how flat it is in projector px). Look at the image once:
   every surface is colored and numbered in list order.
4. Fix the list in one go, by what you see in the image:
   - Name them: `pm surfaces rename s3 poster` (`pm surfaces at 412,233` tells which surface is at a
     camera pixel).
   - Too many pieces of one surface: `pm surfaces merge s4 s5`. Background you don't want lit:
     `pm surfaces rm s1` or `pm surfaces mask s1 on` (stays black).
   - A surface that wasn't split (a poster on a wall, a painted area): `pm surfaces detect --color 40`
     also splits by color, or draw it: `pm surfaces add poster 400,40 600,40 600,150 400,150`
     (camera pixels; 4 points become the content corners). Surfaces later in the list are drawn on top.
   - Small things are dropped below `--min-area` (default 0.4% of the scanned area); lower it if needed.
5. Content: `pm surfaces face poster media cat.gif fit=cover`, `pm surfaces face s2 color #2040ff`,
   `pm surfaces face all off`, HTML with `pm surfaces face s3 html clock`.
6. Look: `pm pattern on` + `pm capture --max-width 1280` (the test pattern shows each surface's
   id and an arrow for "up"), then crops where an outline looks off. If an outline or the content
   corners are a bit off, the user can drag them on the projector: `pm surfaces edit <id>` (round points = outline, squares = content
   corners). The touch-up warp works too.
7. `pm pattern off`, `pm save`, `pm mode stop`, and report the list.

Rescan and detect again whenever the projector, the camera or the objects move (`--keep` adds to the
list instead of replacing it). Content corners are placed so content looks straight from the
camera's point of view; for a different audience position, adjust them with `pm surfaces edit`.

## Mode: manual

The user maps by hand: the whole projector image (or a grid of it) is dragged directly on the
projector until it sits on the objects. You don't measure or fit anything.

1. `pm mode start`. Set up what the user needs to see: `pm pattern on` (labelled faces and outlines)
   and `pm warp edit on` (the control points appear on the projector).
2. Tell the user how it works: drag a point with the mouse on the projector screen, or click it and
   use the arrow keys (Shift = 10 px, Alt = 0.2 px), Tab = next point, R = reset, Esc = done. Start
   with the corner pin (`pm warp grid 1x1`); if the image is right at the corners but off in the
   middle, `pm warp grid 3x3` keeps what was dragged and adds points in between.
3. If the user describes an offset instead ("top left 1 cm too far left"), move points yourself:
   `pm warp move tl dx=-6 dy=0` (output pixels; `pm warp` prints the points in pixels).
4. When the user is happy: `pm warp edit off`, `pm pattern off`, `pm save`, `pm mode stop`.

If the objects are modeled as shapes, the user can also reshape each one by its corners instead of
warping the whole image: `pm reshape <id> edit on` (see "Reshape").

Shapes and the projector pose stay as they are; if the scene has no shapes yet, a single `panel`
covering the area works as a canvas for content.

## Reshape: draggable corners (all modes)

When a real object is not quite the modeled shape (a box that is slightly skewed or squashed, a
panel that is not a rectangle, a face that leans), reshape the shape instead of fighting with its
size and rotation: its 8 bounding box corners can be moved and the faces follow.

- The user drags them: `pm reshape <id> edit on` shows yellow dots in the config window's 3D view, its
  "Through projector" view and on the projector itself. On the projector a dot lands exactly on the
  pixel under the mouse; PageUp / PageDown move it toward / away from the projector. Tell them the keys
  (arrows, Shift = 10 px, Alt = 0.2 px, Tab, R = reset that corner, Esc = done). Selecting another shape
  in the config window moves the dots to it.
- You move them: `pm reshape <id>` lists the corners with how far they moved, world position and
  projector pixel. `pm reshape <id> move top-front-left px=-4 py=2` (projector pixels, depth kept: the
  fast fix for a corner seen off in a screenshot or webcam image), `move top dy=0.01` (all four top
  corners, meters along the shape's axes), `set bottom-front-right x=0.12 z=0.3` (world position, e.g.
  a measured `pm lookup` point), `reset [corner]`.
- Polygons show their vertices instead (`v0, v1, ...`, they stay in the polygon's plane; Insert /
  Delete add and remove one), curved planes their 4 corners plus the pink `bend` point. `pm reshape
  <id> move v2 px=3 py=-1` / `move bend py=6` move them like corners.
- Fix the pose and size first (they move the whole shape); reshape only what is left. Landmarks, ray
  casts and scans use the reshaped shape, and it is saved with the workspace (`shapeEdit` is not).

## Touch-up (all modes)

The output warp moves parts of the rendered image after everything else, like the corner pin or
mesh warp of VJ software. It fixes what is left after any mode in seconds.

- `pm warp` shows it, `pm warp edit on|off` shows the draggable points on the projector, `pm warp
  grid 1x1|3x3|...` changes the grid (keeps the current shape), `pm warp move <tl|tr|bl|br|i,j>
  dx= dy=` moves points by output pixels, `pm warp off|on|reset`.
- Calibrations and scans measure the unwarped projector (their patterns are drawn on top of the
  warp). So after `pm calibrate` applies a new pose, reset the warp (`pm warp reset`) or the
  correction is applied twice; `pm calibrate` warns about it.
- The warp is saved with the workspace; `warpEdit` is not.

## Cameras and precision

- **Placement.** For measuring, the webcam should look at the scene from well away from the projector
  (high and to the side, e.g. looking down onto top surfaces). A camera right next to the lens sees
  almost exactly what the projector sees. That's good for spotting misalignment, but poor for depth: a
  15° offset between camera and projector already made lines on surfaces at different depths shift
  and mislead. The camera must see the top of objects to place things standing on them.
- **Lock exposure, white balance and focus** (the app tries while measuring; also use the camera's own
  software). Auto exposure makes before/after comparisons unreliable, and the focus must be on the
  objects, not on something in front of them.
- **Precision.** The projector's resolution is usually the limit (800×600 ≈ 2 mm per pixel at
  2 m), not the webcam. A 1080p webcam is enough. Crops beat higher resolution, because images reach
  agents downscaled.
- In a dark room with dark surfaces, use difference images (`--diff`) and longer `--settle`.
- **Top surfaces need a camera above them.** A webcam lower than the top of a board can't see the
  depth of the objects standing on it; their positions then only come from guesses or an earlier
  mapping. Recommend a second camera looking down from above (a phone works: `pm phone`) whenever
  items stand on top of something, and add it with `pm cameras add`. It also pins down the main webcam
  pose better than more landmarks on one camera do.
- **Eyeballing well.** Judge edges of projected light (solo, `--diff`, test pattern), not the
  object's own texture, and judge in crops at full resolution, not in a downscaled frame. A camera
  close to the projector shows what the audience near it sees; a camera far to the side or above
  shows depth errors it hides. If an object fits from one camera but not the other, it is off along
  the first camera's view direction. When one view can't settle it, look from a second camera or ask
  for a reference photo before you reach for `pm scan` + `pm fit`.

## Lens calibration (once per webcam, all modes)

Webcams bend straight lines, most at the edges of the image (often 10-40 px at 1080p). Calibrate each
camera's lens once with a printed checkerboard; afterwards every frame the app measures with (dots,
landmarks, scan, `pm webcam`, `pm capture`) is undistorted, and the camera's fov is known exactly, so
the calibration only has to find its position.

1. Print a checkerboard (e.g. 10x7 squares of 25 mm, which is 9x6 inner corners) and tape it flat to
   cardboard. Measure one square.
2. Ask the user to hold it in front of the webcam and slowly move and tilt it: near every corner and
   edge of the image, tilted left/right/up/down by 20-40°, close and far. Then run
   `pm lens capture --count 15 --cols 9 --rows 6 --square 25` (it takes a view about every 1.2 s and
   skips views that are the same as earlier ones). `--image` saves the last frame with the found corners.
3. `pm lens solve`. Good: rms below 0.5 px, coverage 60% or more. The warnings say what to add.
   Then the camera's landmarks are moved into the undistorted image; run `pm calibrate` again.
4. `pm lens` shows the result at any time; `pm lens rm` removes it; `--camera <id>` for extra cameras.
   Recalibrate only if the camera's zoom or resolution changes (moving the camera is fine).

`pm webcam lock on` keeps exposure, white balance and focus fixed until `pm webcam lock off` (the
calibration and the scan lock them for their own duration anyway). If the camera offers no manual
controls, lock them in the camera's own software.

## Several cameras

One webcam position is often too far away or too flat to pin the projector down. Add more cameras;
each gets its own landmarks and solved pose, and `pm calibrate` captures the dots on all of them at
once and solves everything together (one projector, every camera, all dots). In the simulator, two
cameras halved the projector position error compared with either one alone.

```sh
pm webcam devices                                   # USB webcams and virtual ones (DroidCam, Iris, OBS)
pm phone                                            # phone cameras over WebRTC: URL to open on phones, connected phones + fps;
                                                    # for a phone that does not connect: addresses, checks and likely cause
pm cameras add phone --device phone:iphone-k3f      # a WebRTC phone as an extra camera (device id from "pm phone")
pm cameras add phone2 --device phone:android-x7q    # a second phone, same way
pm cameras add cam3 --device 1                      # or a second device, by index or deviceId
pm cameras add phone --stream http://192.168.0.23:8080/video   # or a phone/IP camera stream (MJPEG or JPEG snapshot URL)
pm cameras                                          # list: id, source, landmarks, [pose solved]
pm webcam phone.jpg --camera phone                  # check the image
pm landmarks overlay --grid 100 --camera phone      # then mark 6+ corners for it, like for the main webcam
pm landmarks set box1:top-front-left=412,233 ... --camera phone
pm calibrate                                        # uses every camera with 6+ landmarks; --cameras main,phone to choose
```

- The main webcam is the one chosen in the config window, id `main`. Every per-camera command
  (`webcam`, `landmarks ...`, `scan`, `lookup`, `solve webcam`, `dots suggest`) takes `--camera <id>`.
- Phone as a camera, best option: the built-in WebRTC phone camera (live 1080p60, low latency, no
  app). Several phones can be connected at once. `pm phone` prints the URL to open on the phones and
  lists the connected ones with their device ids `phone:<name>` (the name is set on the phone's page,
  each phone needs a different one); then `pm webcam use phone:<name>` or
  `pm cameras add <id> --device phone:<name>`. Plain `phone` means the first connected phone. The user
  has to open the page and tap Start on each phone; you can't do that for them. If `pm phone` doesn't
  list a phone as connected, ask them to. With 2+ phones, suggest 1080p30 on each to spare the Wi-Fi.
- Phone as a camera, alternatives: a virtual webcam app (DroidCam, Iris/EpocCam, Camo; it then appears in
  `pm webcam devices`) or an IP camera app that serves MJPEG (e.g. "IP Webcam" on Android:
  `http://<phone-ip>:8080/video`, snapshot `.../shot.jpg`). The phone must be on the same network and
  must not move after its landmarks are set. Lock its exposure and focus in the app.
- A camera without 6 landmarks is skipped with a warning; one that can't be read is reported and the
  others are used.
- Placement: put the second camera somewhere clearly different from the first, e.g. close up and
  high, looking down on top surfaces. Two cameras next to each other add little.
- Judge each camera's `rms over N landmarks` line. A camera with a large landmark error drags the
  solution: fix its worst landmark or leave it out with `--cameras`.
- Don't trust a single camera's `measure` alone when the scene is mostly flat: it can fit the dots well
  (low rms) with a wrong pose. Compare the projector pose against the run that used all cameras.
- `--debug` writes one debug image per camera (`calibration-<time>-<id>.png`).

## Reference photos (all modes)

The user can take pictures with the phone camera page (the **Photo** button next to Start, or **…**
for a picture from the phone's camera app/gallery). Each photo is saved with the workspace (copied to
`<workspace>-photos/` on save) and linked to what it shows: an anchor face, a shape's face, a whole
shape or a projector-space surface. The default link is the anchor face being dragged (or the shape
being reshaped), so "drag the anchor, take a photo with a tape on it" needs no typing. The user can add
a note on the phone or in the config window ("Reference photos" panel).

```sh
pm photos                          # p1  Shelf (shelf.front, cuboid 0.8×1.8×0.3 m), anchor a1 ... + note/reading
pm photos --shape shelf            # only that shape's photos (--face front narrows further)
pm photos get p1 --max-width 1600  # saves captures/photo-p1.jpg; then look at the image
pm photos get p1 --crop 1200,800,900,600   # a close-up of the tape (pixels of the full photo)
pm photos reading p1 "front 0.812 x 1.795 m (tape along top and left edge)"
```

- Read measurements from them instead of asking. A tape is read where it crosses the corners or
  edges of the face; zoom in with `--crop` rather than guessing from a small image. Read in the unit
  printed on the tape and convert to meters.
- Always store what you read with `pm photos reading <id> "..."`: the next run (or another agent)
  then uses the number without reading the photo again. Say in your report which values came from
  which photo.
- If a photo is unreadable (blurry, tape not on the edge, corner hidden), say which value is missing
  and ask for a new photo of it rather than for typing it in.
- Without the phone, you can take one with any app camera: `pm photos take --camera phone:<name>
  --shape shelf --face front --note "..."` (`--camera main` = the webcam).

## Content: HTML on faces

After the mapping is done, faces can show live web pages (`pm help`, "HTML on faces"; docs/API.md).

- One source per page, shown on any number of faces: `pm html set <id> <URL | FILE | -> [k=v] --on shape:faces`.
  Use `--markup "<...>"` for short inline pages. Match `width`/`height` to the face's aspect (e.g. a
  0.4 × 0.3 m panel: 1200x900) or use `fit=cover`; `pm geometry <shape>` gives face sizes.
- To wrap one page around an object, make the page as wide as the faces together and give each face
  a `region` (`pm html show <id> box1 front region=0,0,0.25,1`, next face `region=0.25,0,0.25,1`, ...).
- Check a page without the projector: `pm html` (errors, console warnings, paint rate) and
  `pm html frame <id>` (PNG of what it shows). Then `pm screenshot` for the mapped result.
- For data that changes often, don't PATCH the source (that reloads the page and adds undo steps):
  use `pm html send` (message event), `pm html content` (innerHTML) or `pm html eval`.
- Pages are sandboxed: no API access, no camera/microphone, no popups. `pm html input` clicks, types
  and scrolls in a page if it needs interaction.
- Prebuilt widgets need no page of your own: `pm widgets` lists them (clock, advent candles,
  snowflakes, countdown, fireplace, tree, fairy lights, fairy light frame, fairy light strip,
  icicles, greeting, starfield, aquarium, lava lamp,
  scrolling text, fireworks) with their options; `pm widget advent box1 front candles=white` shows one
  (run it again with other options to change it). The page takes the face's aspect by itself, so no
  width/height or `fit` is needed. Check it with `pm html frame w-box1-front`. In the config window:
  face content "Prebuilt widget". Previews of all of them: open `src/widgets/gallery.html` in a browser.

## Saving the result

Changes are autosaved, but save a finished or known-good mapping as a workspace so it can be restored:
`pm workspace` shows the open one (and unsaved changes), `pm save` saves it again, `pm save <file.pmws>`
saves a new one (HTML sources included; HTML files in the media folder are copied with `--copy-media`), `pm open <file|N>` / `pm recent` bring one back (`pm undo` reverts an open). Before a
risky experiment on a mapping the user is happy with, `pm save` first.

## Collaboration (another person on another PC)

The user may be editing the same scene from a second PC (`pm collab` shows `Hosting` and the
people in the session). Then:
- Their changes appear in `pm state` as they make them. Read the scene again before a batch that
  rewrites shapes they might be working on. `pm collab` shows what each person has selected.
- `pm undo` stays global and takes back the last change, **whoever made it**. While someone else is
  editing, revert your own change by setting the old values again instead of using `pm undo`.
- To host so someone can join: `pm collab host` (tell the user the code and address it prints).
  `pm collab stop` ends the session.
- If this app is a guest (`pm collab` says "Guest of ..."), every command except `pm state` and
  `pm collab ...` answers 409. Drive the host's API instead, or `pm collab call <method> '[args]'`;
  `pm collab call undo` takes back only your own last change.

## Testing without hardware

Start the app with `--sim-camera`: a simulated webcam sees the modeled scene lit by a hidden "true"
projector (current pose + `PM_SIM_OFFSET`). Any extra camera you add is simulated too, from a
second preset position. `pm raw GET /api/sim` returns the truth, and
`pm calibrate` should recover it to a few millimeters. See CLAUDE.md, "Development".
`PM_SIM_ALBEDO='{"box1":0.015}'` makes shapes dark (default 0.8) to try `--focus` and the boost pass.
`PM_SIM_SCENE=real.json` (`{ "shapes": [...] }`) makes the simulated camera see other shapes than the
model, to practice measuring: `pm scan`, `pm reconstruct`, `pm fit` should bring the model to the
shapes in the file. The simulated cameras are placed around the middle of the shapes, so they move when
shapes are added; set the calibration's camera pose again from `pm raw GET /api/sim` after that.
