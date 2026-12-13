#!/usr/bin/env node
'use strict';
// Command line client for the projection mapping app's HTTP API.
// Run `node bin/pm.js help` (or `npm run cli -- help`) for usage.

const fs = require('fs');
const path = require('path');

const HELP = `Usage: pm <command> [args] [--url http://127.0.0.1:7777] [--token TOKEN]

Mapping mode (read it before every agent run; follow AGENTS.md, "Mode: <id>")
  mode                               Current mode, its recipe, budget and the running timer
  mode list                          All modes
  mode set <id> [minutes=N rounds=N] Choose the mode (also in the config window); budget for fast-agent
  mode start | mode stop             Start / stop the run timer (pm mode then shows the time left)

Scene
  state                              Print the whole scene as JSON
  shapes                             List shapes (one line each)
  shape <id>                         Print one shape as JSON
  add <type> [k=v ...]               Add a shape, e.g. add cuboid id=box2 size.x=0.4 position.y=0.2
                                     Types: cuboid (bevel=edge radius), cylinder (radiusTop= for cones),
                                     panel, sphere, wedge, lathe (profile=[[r,y],...]),
                                     extrusion (outline=[[x,y],...] depth=), mesh (model=FILE scale= anchor=),
                                     polygon (outline=[[x,y],...], flat), curved (size.x= size.y= bend.z=
                                     [bend.x= bend.y=] bendAxis=y|x: a panel bent by its middle point)
  geometry <id>                      Triangles, face areas and bounds of a shape (local and world)
  model add <file> [k=v ...]         Upload an OBJ/STL/PLY/GLB file and add a mesh shape for it,
                                     e.g. model add vase.stl id=vase scale=0.001 anchor=bottom position.x=0.3
  model info <name>                  Vertices, triangles and size of a model file in the media folder
  set <id|projector|settings|calibration> k=v ..
                                     Set values by dotted path, e.g. set box1 position.x=0.12 rotation.y=30
  nudge <id|projector> k=delta ..    Add to numeric values, e.g. nudge projector rotation.x=-0.5 position.z=0.01
  rm <id>                            Remove a shape
  face <id> <face|all|a,b> <color #rrggbb | media FILE [fit=cover] | html SOURCE | off> [k=v ...]
                                     Set face content, e.g. face cyl1 side media cat.gif fit=cover
                                     region=x,y,w,h shows part of the image or page (0..1 from top left)
  undo | redo                        Step through change history

Collaboration (another PC on the same network edits this scene live; see README, "Collaboration")
  collab                             Status: hosting (code, addresses, people), guest of whom, or off
  collab host [--code 123456] [--name "Studio PC"]   Host a session: others join with the code
  collab stop                        Stop hosting (everyone who joined is disconnected)
  collab kick <person|id>            Remove someone from the session you host
  collab hosts                       Hosts announcing themselves on the network
  collab join <address[:port]|name> --code 123456 [--name Anna]
                                     Join a host (an address, or a name from collab hosts). Until you
                                     leave, this app edits the host's scene; its own scene is kept
  collab leave                       Leave the session, back to this PC's own scene
  collab call <method> [json args]   On a guest: a scene change on the host, as you, e.g.
                                     collab call patchShape '["box1", {"name": "Door"}]'; collab call undo

Workspaces (shapes, projector, calibration, settings and media references in one .pmws file)
  workspace                          Show the open workspace, unsaved changes and the recent list
  save [file] [--copy-media]         Save the workspace (no file = save the open one again).
                                     --copy-media copies the used media next to the file (<name>-media/)
  open <file|N>                      Open a workspace file, or number N from \`recent\` (alias: load)
  recent [clear]                     List recently used workspaces (or clear the list)
  new [--clear-projector]            Start an untitled workspace without shapes (keeps the projector
                                     and its calibration unless --clear-projector)

Groups, solo, masks, templates
  group                              List groups
  group create <id> [shape ...] [position.x=..]  New group; listed shapes join and keep their place
  group join <id> <shape ...>        Shapes join a group (keep their place in the world)
  group leave <shape ...>            Shapes leave their group
  group rm <id> [--delete-shapes]    Remove a group (its shapes stay, unless --delete-shapes)
                                     Move a group with set/nudge: nudge board position.x=0.01 rotation.y=1
  solo <shape|group> | solo off      Light only that shape or group (white), everything else black
  mask <shape> on|off                Mask / occluder: always black, hides what is behind it
  shelf <id> [width=0.8 height=0.8 depth=0.3 cols=1 rows=3 thickness=0.018 back=true position.x=..]
                                     Build a shelf (sides, top, bottom, boards, dividers, back) as a group
  add panel id=sign size.x=0.4 size.y=0.3   Flat panel (one face, "front" = +Z)

Projector-space surfaces (modes simple-2d and projector-space: 2D regions of the projector image, no 3D model)
  surfaces                           List surfaces: id, kind, name, content, camera centroid/bbox, area, planarity
  surfaces plane <id> <x,y> <x,y> <x,y> <x,y> [--units px|uv|camera] [--mask]
                                     Draw a plane: corners top-left, top-right, bottom-right, bottom-left in
                                     projector pixels (default), image fractions (uv) or webcam pixels
                                     (camera: carried over through the last pm scan, --image-width W)
  surfaces poly <id> <x,y> <x,y> <x,y> [...] [--units ..] [--mask]   Draw a polygon (any number of points)
  surfaces curve <id> <x,y> x4 [--bend x,y] [--units ..]   Draw a curved plane: corners + bend point
                                     (where the middle of the content goes; default: flat, drag it later)
  surfaces points <id>               Its points in projector pixels (outline p0.., corners tl tr br bl, bend)
  surfaces move <id> <point> dx= dy= [<point> x= y= ...]   Move points by / to projector pixels.
                                     <point>: p3 (outline), tl tr br bl (corners), bend, all (whole surface)
  surfaces bend <id> <x,y> | off     Bend a plane: its middle goes to projector pixel x,y (off = flat)
  surfaces front <id>                Draw it last (on top of the others)
  surfaces detect [--color 40] [--min-area 0.004] [--crease 0.22] [--keep] [--image FILE]
                                     Find the surfaces in the last scan (pm scan first) and replace the
                                     list (--keep adds); --image saves the camera image with numbered surfaces
  surfaces image [FILE]              That image again (numbers = position in the list, 1-based)
  surfaces at <x>,<y> [--image-width W]   Which surface is at a camera pixel
  surfaces add <id> <x,y> <x,y> <x,y> [...] [--image-width W]
                                     New surface from a polygon in the camera image (4 points = content corners)
  surfaces rename <id> <new> | surfaces rm <id ...|all> | surfaces merge <id> <id> [...]
  surfaces face <id|all> <color #rrggbb | media FILE | html SOURCE | off> [fit=cover rotation=90 ...]
  surfaces edit <id> | surfaces edit off   Drag the outline (round) and content corners (square) on the projector
  surfaces mask <id> on|off | surfaces hide|show <id>

Reshape: drag the 8 corners of a shape's bounding box (faces follow), on top of any mapping mode
  reshape <id>                       Corners: how far each moved, world position, projector pixel
  reshape <id> edit on|off           Show the dots on the projector and in the config window's views
  reshape <id> move <corner> dx=0.01 [dy= dz=] [<corner> ...]   Move in meters along the shape's axes
  reshape <id> move <corner> px=-4 py=2   Move in projector pixels (keeps its distance to the projector)
  reshape <id> set <corner> x= y= z=  Put a corner at a world position (meters)
  reshape <id> reset [corner]        Undo the reshape (all corners, or some)
                                     <corner>: top-front-left, front-left (2), top (4), 0-7 or all
                                     Polygons: their vertices v0, v1, ... instead (px moves stay in the
                                     polygon's plane); curved planes: the corners plus "bend" (its middle)

Touch-up: output warp (corner pin / mesh), on top of any mapping mode
  warp                               Show the warp (grid, points, active, editing)
  warp edit on|off                   Drag points on the projector with the mouse (arrows, Tab, Esc)
  warp grid <cols>x<rows>            1x1 = corner pin; 2x2 ... 16x16 = mesh warp (keeps the current shape)
  warp move <point> [dx=PX dy=PX | du= dv= | u= v=] ...
                                     Move points: tl, tr, bl, br, index, or i,j; e.g. warp move tl dx=-4 dy=2
  warp on | warp off | warp reset    Enable / disable (keeps points) / back to no distortion

Projector and output
  projector                          Print projector pose and lens
  look-at <x> <y> <z>                Point the projector at a world position (keeps roll)
  pattern on|off                     Calibration test pattern (labelled faces, grid, outlines)
  edges on|off                       White outlines over the normal content
  blackout on|off                    Output pure black
  displays                           List monitors
  output <monitor|displayId> [--windowed]
                                     Move the output window to monitor 1, 2, 3 ... (or a display id), fullscreen by default

Reference photos (taken with the phone page's Photo button, saved with the workspace)
  photos [--shape S] [--face F] [--json]   List photos: what each shows, the user's note, your reading
  photos get <id> [file] [--max-width N] [--crop x,y,w,h]   Save the image (default captures/photo-<id>.jpg)
  photos take [--camera phone:<name>|main|<id>] [--shape S --face F | --surface ID] [--note "..."]
                                     Take one with an app camera (no --shape/--surface: linked to the
                                     anchor face being dragged, or the shape being reshaped)
  photos add <file> [--shape S --face F | --surface ID] [--note "..."]   Add an image file
  photos reading <id> "<text>"       Store what you read from it (e.g. "front width 0.812 m"), so no one reads it twice
  photos note <id> "<text>" | photos link <id> <shape[.face] | surface:ID | none> | photos rm <id ...>

Media
  media                              List media files
  media add <file> [file ...]        Upload images, GIFs or videos
  media rm <name>                    Delete a media file

HTML on faces (live web pages: animated, scripted, interactive; one page per source, any number of faces)
  html                               List sources: where they are shown, fps, errors, console messages
  html set <id> <URL | FILE | -> [k=v ...] [--on shape:face,face ...]
                                     Create or change a source. URL = http(s)://..., FILE = an .html file
                                     (path, or a name in the media folder), "-" = markup from stdin,
                                     or --markup "<h1>Hi</h1>". k=v: width= height= (px, default 1280x720)
                                     fps= (30) zoom= (1) transparent=true audio=true.
                                     --on box1:front,top --on cyl1:all  shows it there (same undo step)
  html show <id> <shape> <face|all|a,b> [fit=cover rotation=90 region=x,y,w,h]
                                     Show a source on faces (same as: face <shape> <faces> html <id>)
  html send <id> <json|text>         Deliver a message to the page (window "message" event, e.data)
  html content <id> <markup|-> [--selector CSS]  Replace an element's innerHTML (default body) live
  html eval <id> "<js>"              Run JavaScript in the page and print the result
  html input <id> click X Y | move X Y | down X Y | up X Y | scroll DX DY [X Y] | key KEY | type "text"
                                     Input in page pixels (or u=0.5 v=0.5 as fractions)
  html frame <id> [file] [--max-width N]   Save what the page shows now as PNG
  html reload <id>                   Reload the page
  html rm <id> [id ...] | html clear Remove sources (faces showing them go back to their color)

Prebuilt widgets (ready-made animated pages that fit any face: clock, advent candles, snowflakes, ...)
  widgets [--json]                   List widgets and their options (name=default)
  widget <name> <shape> [face|all|a,b] [option=value ...] [--id ID]
  widget <name> surface:<id> [option=value ...] [--id ID]
                                     Show a widget on faces (or a projector-space surface). The page
                                     takes the face's aspect. Options as listed by pm widgets, plus
                                     resolution= (long side px, 1024) fps= (30) transparent=true.
                                     Same widget + target again: changes its options. Default source
                                     id w-<shape>-<face>; then also: pm html get/frame/rm <id>

Feedback loop images (default folder: ./captures)
  screenshot [file] [--max-width N] [--jpeg] [--crop x,y,w,h]   Save what the projector output shows
  webcam [file] [--max-width N] [--png] [--crop x,y,w,h]        Save the current webcam frame
         [--diff [--gain G]] [--settle-ms MS]                   --diff: projection on minus off (only the projected light)
         [--raw]                                --raw: without lens undistortion
  webcam devices                               List cameras
  webcam lock on|off                           Keep exposure, white balance and focus fixed (until off)
  webcam use <deviceId|index>                  Switch camera
  phone                                        Phone cameras (WebRTC): address to open on phones, connected phones, fps
  capture [dir] [--max-width N]                Save a webcam frame and an output screenshot together

Bulk changes (one call, one undo step)
  batch <file|-> [...] [--measure]   Apply many operations from JSON files ([{op, ...}] or {ops:[...]}),
                                     text files with one CLI command per line (add/set/nudge/rm/face/mask/group),
                                     or "-" for stdin. --measure runs a measuring calibration afterwards.
  do "<cmd>" "<cmd>" ... [--measure] Same with commands as arguments, e.g.
                                     do "set box1 position.x=0.1" "nudge cyl1 rotation.y=2" "add cuboid id=box2"

Automatic calibration (projects coded dots, finds them in the webcam, solves the projector)
  calibrate [options]                Measure and apply. Prints a compact summary (--json for everything).
      --dry-run                      Measure only, don't change the projector (same as: measure)
      --cols N --rows N --size F     Dot grid density and dot radius (fraction of spacing, 0.05-0.45)
      --color #rrggbb --background #rrggbb
      --settle MS --average N        Wait per frame / frames averaged per pattern
      --fix fov,lensShift,...        Keep these projector values, solve the rest
      --fov-range MIN,MAX            Allowed vertical fov (default: from projector.throwRatio if set)
      --no-floor                     Don't use dots on the floor (y = 0)
      --snap PX | --no-snap          Snap landmarks to image corners within PX (default 1.2% of width),
                                     found with the projector dark; a snap is kept only if it lowers
                                     the landmark rms (see "snap" per camera in --json)
      --focus [id,id]                Denser dots on the modeled shapes (all, or these shapes/groups),
                                     normal grid elsewhere. Needs a roughly right projector pose
      --no-boost | --boost-gain N    Dots on shapes that no camera decoded (dark surfaces) are shown
                                     again with exposure x N (default 4, if the camera allows) and 4x
                                     averaging; --no-boost skips that second pass
      --debug [file]                 Save the debug image (dots, landmarks, model wireframe; one per camera)
      --cameras main,cam2            Use only these cameras (default: every camera with 6+ landmarks)
  measure [options]                  Same as calibrate --dry-run: how far off is the current mapping?
  dots on|off [--cols N ...]         Show the dot grid by hand (and change its settings)
  dots suggest [--apply]             Pick the dot color that conflicts least with the scene (greenscreen-style)
  landmarks                          List landmarks (model corners marked in the webcam image)
  landmarks points                   List usable model points (+ predicted webcam pixels once solved)
  landmarks set <point>=<x>,<y> ... [--image-width W|FILE]
                                     Mark points. Webcam pixels everywhere (landmarks, lookup, surfaces,
                                     scanmesh) are full-frame pixels unless --image-width gives the width
                                     of the image they were read off (or that image file); points outside
                                     the image are rejected
  landmarks rm <point ...|all>
  landmarks overlay [file] [--grid 100] [--max-width N] [--crop x,y,w,h] [--snap]
                                     Webcam frame with landmarks, solved model wireframe, pixel grid
      landmarks, webcam, scan, lookup, solve webcam and dots suggest take --camera <id> (default: main)

Lens calibration (once per webcam; a printed checkerboard; frames are undistorted afterwards)
  lens [--camera id]                 Lens status: calibrated?, rms, coverage, distortion at the edges
  lens capture [--count 15] [--cols 9 --rows 6 --square 25] [--interval 1200] [--image FILE]
                                     Collect checkerboard views while someone moves and tilts the board;
                                     cols/rows = inner corners (a board of 10x7 squares has 9x6)
  lens solve [--dry-run] [--k3]      Solve and apply the lens (landmarks move with it; calibrate again)
  lens reset | lens rm               Drop the collected views / remove the lens

Cameras (each has its own landmarks and solved pose; calibrate combines all of them)
  cameras                            List cameras
  cameras add <id> --device <index|deviceId>   Another webcam device (DroidCam, Iris, USB...), see "webcam devices"
  cameras add <id> --stream <url>    Phone or IP camera: MJPEG stream or JPEG snapshot URL
  cameras rm <id>

Projector image tools
  overlay rect <u0> <u1> <v0> <v1> [#color] [--fill] [--width PX]
  overlay line <u0> <v0> <u1> <v1> [#color] [--width PX]
  overlay grid <cols> <rows> [#color] [--width PX]       Grid over the whole projector image
  overlay point <u> <v> [#color] [--radius PX]
  overlay text <u> <v> <text> [#color] [--size PX]
  overlay clear | overlay                                Remove everything / print the overlay
      u, v = 0..1 across and down the projector image. Drawn over the scene without changing it;
      --replace draws on black instead of the scene, --new drops earlier items first.
  scan [--skip N] [--settle MS] [--report] [--no-latency]
                                     Gray-code scan (~20-40 s): which projector pixel lights each webcam pixel.
                                     Measures the webcam latency first (sets the wait unless --settle),
                                     grabs late frames again, fails with a reason; --report: per frame
  scan image [file]                  Save the scan as an image (red = projector x, green = projector y)
  lookup <x>,<y> ... [--image-width W|FILE] [--radius PX]
                                     Projector pixel and u/v for webcam pixels (needs a scan)
  solve <projector|webcam> --points <file.json> [--fov DEG] [--fov-range MIN,MAX] [--fix ...] [--dry-run]
                                     Pose from known 3D points and their image positions. File: [{ "world": {x,y,z}
                                     or "point": "box1:top-front-left", "u", "v" (or "x","y" pixels) }]

Measuring shapes (needs a scan and a calibrated projector and webcam)
  anchor                             List anchor faces (mode anchor)
  anchor add <shape> --width W --height H [--depth D] [--bottom B] [--x X] [--z Z]
                                     New cuboid whose front face was measured (W x H m); its corners
                                     appear on the projector for dragging onto the real face
  anchor add <cuboid> --face front|top|left|right|back [--width W --height H]
                                     Another face of an existing cuboid as an anchor
  anchor edit <id> | anchor edit off Drag that anchor's corners again / stop
  anchor solve [--fix fov,lensShift] [--keep] [--dry-run]
                                     Projector pose from the dragged corners (2+ faces: fov, lens shift too)
  anchor camera [--camera-fov DEG]   Webcam pose from the last scan and the anchor faces
  automap [--self] [--projector-height M | --camera-height M] [--camera-fov DEG] [--scan]
                                     One-shot model from the scan: poses (existing calibration, or
                                     self-calibrated from the scan with --self / when uncalibrated),
                                     floor, walls, and a fitted box or cylinder per object
  automap show | automap image [FILE]   The last proposal; webcam image with numbered objects
  automap apply [obj1=Name ...] [--drop obj3,wall1] [--types obj2=cylinder] [--keep] [--no-walls] [--no-refine]
                                     Apply poses + shapes as one undo step (replaces all shapes unless
                                     --keep), then fit each new shape to the measurement
  reconstruct [--step 2] [--max-gap 0.01]
                                     Triangulate the scan into 3D points and compare them with the model:
                                     per shape mm error, overhang (model too big), beyond (object bigger)
  deviation [id ...] [--image FILE] [--tolerance 0.03]
                                     The same comparison again after changing shapes (no new scan needed);
                                     --image saves a heat map: green = within 3 mm, blue = real surface behind
                                     the model, yellow/red = in front, magenta = not modeled, gray = floor
  fit all [--dry-run]                Fit every visible shape that has measured points, one line each
  fit <id> [params=a,b,...] [--profile N] [--dry-run]
                                     Fit a shape to the measured points (least squares). Default params per type,
                                     e.g. params=position.x,position.z,radius. --profile N (lathe): measure the
                                     profile in N height slices. Applied only if the error goes down
  scanmesh <shape> [id=NEW] [--keep] | scanmesh --crop x,y,w,h id=NEW [--image-width W]
                                     Mesh of the measured surface as a new mesh shape (OBJ in the media folder);
                                     hides <shape> unless --keep. --smooth N, --jump M (depth edge, m)
  points <file.ply> [--shape id]     Save the measured points (all, or one shape's) as a PLY file

Other
  raw <METHOD> <path> [json]         Call any API endpoint, e.g. raw GET /api
  help

Paths use the shape's own fields: position.x, rotation.y, size.z, radius, height, visible, name,
faces.front.color, faces.side.media, faces.top.kind, ... Projector: position.*, rotation.*, fov,
lensShift.x, lensShift.y, model, throwRatio.min, throwRatio.max. Settings: testPattern, showEdges, blackout, dots, background.
`;

function printDeviation(r) {
  const rows = Object.entries(r.shapes);
  if (!rows.length) return;
  out(`${'shape'.padEnd(14)} ${'points'.padStart(6)} ${'rms mm'.padStart(7)} ${'mean mm'.padStart(8)} ${'p90 mm'.padStart(7)} ${'overhang'.padStart(8)} ${'beyond'.padStart(6)}  hint`);
  for (const [id, s] of rows) {
    const f = (v, w) => String(v ?? '-').padStart(w);
    out(`${id.padEnd(14)} ${f(s.points, 6)} ${f(s.rmsMm, 7)} ${f(s.meanMm, 8)} ${f(s.p90Mm, 7)} ${f(s.overhang, 8)} ${f(s.beyond, 6)}  ${s.hint}`);
  }
  for (const w of r.warnings || []) out(`Warning: ${w}`);
}

function formatRecent(list) {
  return list.map((r, i) => `  ${String(i + 1).padStart(2)}  ${r.name.padEnd(24)} ${r.path}${r.exists ? '' : '  (missing)'}`).join('\n');
}

// ---------- args ----------
const VALUE_OPTS = ['code', 'markup', 'id', 'selector', 'on', 'step', 'max-gap', 'tolerance', 'profile', 'image', 'shape', 'smooth', 'jump', 'url', 'token', 'max-width', 'quality', 'crop', 'cols', 'rows', 'size', 'color', 'background', 'settle', 'average', 'fix', 'snap', 'image-width', 'image-height', 'grid', 'debug', 'margin', 'fov-range', 'settle-ms', 'gain', 'width', 'height', 'radius', 'skip', 'points', 'fov', 'camera', 'cameras', 'device', 'stream', 'projector-height', 'camera-height', 'camera-fov', 'drop', 'types', 'face', 'depth', 'bottom', 'x', 'z', 'name', 'note', 'surface', 'focus', 'boost-gain', 'units', 'bend', 'min-area', 'crease', 'depth-jump'];
const argv = process.argv.slice(2);
const opts = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    let val = true;
    if (v !== undefined) val = a.slice(3 + k.length);
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') && VALUE_OPTS.includes(k)) val = argv[++i];
    if (k === 'on') (opts.on = opts.on || []).push(val);
    else opts[k] = val;
  } else pos.push(a);
}
const BASE = (opts.url || process.env.PM_URL || 'http://127.0.0.1:7777').replace(/\/$/, '');
const TOKEN = opts.token || process.env.PM_TOKEN || null;

// ---------- http ----------
async function api(method, p, body, { raw = false, contentType } = {}) {
  const headers = {};
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  let payload;
  if (Buffer.isBuffer(body)) {
    payload = body;
    headers['Content-Type'] = contentType || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(BASE + p, { method, headers, body: payload });
  } catch (err) {
    throw new Error(`Cannot reach the app at ${BASE} (${err.cause?.code || err.message}). Is it running? Start it with "npm start".`);
  }
  if (!res.ok) {
    let msg = await res.text();
    try {
      msg = JSON.parse(msg).error || msg;
    } catch {}
    throw new Error(`${res.status}: ${msg}`);
  }
  if (raw) return Buffer.from(await res.arrayBuffer());
  return res.json();
}

// ---------- helpers ----------
function parseValue(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  if (/^-?\d*\.?\d+(e-?\d+)?$/i.test(v)) return parseFloat(v);
  if (/^[[{"]/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {}
  }
  return v;
}

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => (o = o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}));
  o[keys[keys.length - 1]] = value;
  return obj;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function kvPatch(pairs) {
  const patch = {};
  for (const pair of pairs) {
    const i = pair.indexOf('=');
    if (i < 1) throw new Error(`Expected key=value, got "${pair}"`);
    setPath(patch, pair.slice(0, i), parseValue(pair.slice(i + 1)));
  }
  return patch;
}

// region=x,y,w,h (fractions of the image from its top left) -> { x, y, width, height }
function regionKv(o) {
  if (typeof o.region === 'string') {
    const [x, y, width, height] = o.region.split(',').map(Number);
    o.region = { x, y, width, height };
  }
  return o;
}

const camQ = () => (opts.camera ? `?camera=${encodeURIComponent(opts.camera)}` : '');
const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const onOff = (v) => {
  if (!['on', 'off', 'true', 'false', '1', '0'].includes(v)) throw new Error('Expected on or off');
  return ['on', 'true', '1'].includes(v);
};
const fmt = (v) => `(${[v.x, v.y, v.z].map((n) => +n.toFixed(4)).join(', ')})`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function imgQuery(extra = {}) {
  const q = new URLSearchParams(extra);
  if (opts['max-width']) q.set('maxWidth', opts['max-width']);
  if (opts.quality) q.set('quality', opts.quality);
  if (opts.crop) q.set('crop', opts.crop);
  if (opts.diff) q.set('diff', '1');
  if (opts.gain) q.set('gain', opts.gain);
  if (opts['settle-ms']) q.set('settle', opts['settle-ms']);
  if (opts.camera) q.set('camera', opts.camera);
  if (opts.raw) q.set('raw', '1');
  return q.toString() ? `?${q}` : '';
}

async function saveImage(endpoint, file, ext, query) {
  const buf = await api('GET', endpoint + query, undefined, { raw: true });
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, buf);
  return path.resolve(file);
}

let groupIds = null;
async function isGroup(id) {
  if (['projector', 'settings', 'calibration'].includes(id)) return false;
  if (!groupIds) groupIds = (await api('GET', '/api/groups').catch(() => [])).map((g) => g.id);
  return groupIds.includes(id);
}

async function target(id) {
  if (id === 'projector') return { kind: 'projector', get: () => api('GET', '/api/projector'), patch: (b) => api('PATCH', '/api/projector', b) };
  if (id === 'settings') return { kind: 'settings', get: () => api('GET', '/api/settings'), patch: (b) => api('PATCH', '/api/settings', b) };
  if (await isGroup(id)) {
    const enc = encodeURIComponent(id);
    return { kind: 'group', get: () => api('GET', `/api/groups/${enc}`), patch: (b) => api('PATCH', `/api/groups/${enc}`, b) };
  }
  if (id === 'calibration') return { kind: 'calibration', get: () => api('GET', '/api/calibration'), patch: (b) => api('PATCH', '/api/calibration', b) };
  const enc = encodeURIComponent(id);
  return { kind: 'shape', get: () => api('GET', `/api/shapes/${enc}`), patch: (b) => api('PATCH', `/api/shapes/${enc}`, b) };
}

// ---------- commands ----------
const commands = {
  help: () => out(HELP),
  state: async () => out(await api('GET', '/api/state')),
  shapes: async () => {
    const shapes = await api('GET', '/api/shapes');
    if (!shapes.length) return out('No shapes.');
    for (const s of shapes) {
      const dims = ({
        cuboid: () => `size ${fmt(s.size)}${s.bevel ? ` bevel ${s.bevel}` : ''}`,
        panel: () => `size ${fmt(s.size)}`,
        wedge: () => `size ${fmt(s.size)}`,
        cylinder: () => `r ${s.radius}${s.radiusTop !== undefined ? ` rTop ${s.radiusTop}` : ''} h ${s.height}`,
        sphere: () => `r ${s.radius}`,
        lathe: () => `profile ${s.profile.length} points, h ${+(Math.max(...s.profile.map((p) => p[1])) - Math.min(...s.profile.map((p) => p[1]))).toFixed(4)}`,
        extrusion: () => `outline ${s.outline.length} points, depth ${s.depth}`,
        mesh: () => `model ${s.model || '(none)'} scale ${fmt(s.scale)} anchor ${s.anchor}`,
      }[s.type] || (() => ''))();
      const faces = Object.entries(s.faces).map(([f, c]) => `${f}:${c.kind === 'media' ? c.media : c.kind === 'off' ? 'off' : c.color}`).join(' ');
      out(`${s.id.padEnd(8)} ${s.type.padEnd(8)} pos ${fmt(s.position)} rot ${fmt(s.rotation)} ${dims}${s.visible ? '' : ' [hidden]'}\n         ${faces}`);
    }
  },
  shape: async ([id]) => out(await api('GET', `/api/shapes/${encodeURIComponent(id)}`)),
  geometry: async ([id]) => out(await api('GET', `/api/shapes/${encodeURIComponent(id)}/geometry`)),
  model: async ([sub, file, ...kv]) => {
    if (sub === 'info') return out(await api('GET', `/api/models/${encodeURIComponent(file)}`));
    if (sub === 'add') {
      const up = await api('POST', `/api/media?name=${encodeURIComponent(path.basename(file))}`, fs.readFileSync(file));
      const info = await api('GET', `/api/models/${encodeURIComponent(up.name)}`);
      if (info.error) throw new Error(`${up.name}: ${info.error}`);
      out(`Uploaded ${up.name}: ${info.triangles} triangles, size ${fmt(info.size)} (model units)`);
      return out(await api('POST', '/api/shapes', { anchor: 'bottom', ...kvPatch(kv), type: 'mesh', model: up.name }));
    }
    throw new Error('Usage: model add <file> [k=v ...] | model info <name>');
  },
  add: async ([type, ...kv]) => out(await api('POST', '/api/shapes', { ...kvPatch(kv), type })),
  set: async ([id, ...kv]) => {
    if (!id || !kv.length) throw new Error('Usage: set <id|projector|settings> key=value ...');
    out(await (await target(id)).patch(kvPatch(kv)));
  },
  nudge: async ([id, ...kv]) => {
    if (!id || !kv.length) throw new Error('Usage: nudge <id|projector> key=delta ...');
    const t = await target(id);
    const cur = await t.get();
    const patch = {};
    for (const pair of kv) {
      const [k, d] = pair.split('=');
      const base = getPath(cur, k);
      if (typeof base !== 'number') throw new Error(`"${k}" is not a number on ${id}`);
      setPath(patch, k, Math.round((base + parseFloat(d)) * 1e6) / 1e6);
    }
    out(await t.patch(patch));
  },
  rm: async ([id]) => out(await api('DELETE', `/api/shapes/${encodeURIComponent(id)}`)),
  face: async ([id, faces, kind, value, ...kv]) => {
    if (!id || !faces || !kind) throw new Error('Usage: face <id> <face|all|a,b> <color #rrggbb | media FILE | html SOURCE | off> [k=v ...]');
    const content = { kind };
    if (kind === 'color') content.color = value;
    else if (kind === 'media') content.media = value;
    else if (kind === 'html') content.html = value;
    else if (kind !== 'off') throw new Error('Face kind must be color, media, html or off');
    else if (value) kv.unshift(value);
    Object.assign(content, regionKv(kvPatch(kv)));
    out(await api('POST', `/api/shapes/${encodeURIComponent(id)}/faces`, { faces: faces === 'all' ? 'all' : faces.split(','), content }));
  },
  widgets: async () => {
    const list = await api('GET', '/api/widgets');
    if (opts.json) return out(list);
    for (const w of list) {
      out(`${w.id.padEnd(12)} ${w.category.padEnd(10)} ${w.name}: ${w.description}`);
      out(`             ${w.options.map((o) => `${o.key}=${o.type === 'choice' ? o.choices.map((c) => c[0]).join('|') : o.default === '' ? `<${o.type}>` : o.default}`).join('  ')}`);
    }
  },
  widget: async ([name, target, ...rest]) => {
    if (!name || !target) throw new Error('Usage: widget <name> <shape> [face|all|a,b] [option=value ...] | widget <name> surface:<id> [option=value ...] (see pm widgets)');
    let faces = 'all';
    if (!target.startsWith('surface:') && rest.length && !rest[0].includes('=')) faces = rest.shift();
    const SOURCE_KEYS = ['fps', 'resolution', 'transparent', 'autosize', 'width', 'height', 'zoom', 'name'];
    const body = { widget: name, options: {} };
    for (const [k, v] of Object.entries(kvPatch(rest))) {
      if (SOURCE_KEYS.includes(k)) body[k] = v;
      else body.options[k] = v;
    }
    const safe = (x) => String(x).replace(/[^\w.-]+/g, '_');
    const id = opts.id ? String(opts.id) : target.startsWith('surface:') ? `w-${safe(target.slice(8))}` : `w-${safe(target)}${faces === 'all' ? '' : `-${safe(faces)}`}`;
    body.on = target.startsWith('surface:') ? { [target]: true } : { [target]: faces === 'all' ? 'all' : faces.split(',') };
    await api('PATCH', `/api/html/${encodeURIComponent(id)}`, body);
    // Status after the page has been sized to its face.
    await new Promise((r) => setTimeout(r, 300));
    const r = await api('GET', `/api/html/${encodeURIComponent(id)}`);
    if (opts.json) return out(r);
    const changed = Object.entries(r.options).map(([k, v]) => `${k}=${v}`).join(' ');
    out(`${name} on ${r.on.map((o) => (o.surface ? `surface:${o.surface}` : `${o.shape}.${o.face}`)).join(' ')} (source ${r.id}, ${r.width}x${r.height} @${r.fps} fps)\n  ${changed}`);
  },
  html: async ([sub, id, ...args]) => {
    const enc = encodeURIComponent(id || '');
    const need = () => {
      if (!id) throw new Error(`Usage: html ${sub} <id> ... (see pm help)`);
    };
    switch (sub || 'list') {
      case 'list':
      case 'ls': {
        const list = await api('GET', '/api/html');
        if (opts.json) return out(list);
        if (!list.length) return out('No HTML sources. Add one with: pm html set <id> <URL | FILE | -> [--on shape:faces]');
        for (const x of list) {
          const what = x.kind === 'widget' ? `${x.widget} ${Object.entries(x.options).map(([k, v]) => `${k}=${v}`).join(' ')}` : x[x.kind];
          out(`${x.id.padEnd(12)} ${x.kind.padEnd(6)} ${x.width}x${x.height} @${x.fps} fps${x.transparent ? ' transparent' : ''}  ${what.length > 70 ? what.slice(0, 70) + '…' : what}`);
          out(`             ${x.on.length ? `on ${x.on.map((o) => (o.surface ? `surface:${o.surface}` : `${o.shape}.${o.face}`)).join(' ')}` : 'not shown'} · ${x.painting ? `painting ${x.paintFps} fps` : x.running ? 'paused' : 'not started'}${x.frameSize ? ` · frame ${x.frameSize.width}x${x.frameSize.height}` : ''}${x.title ? ` · "${x.title}"` : ''}`);
          if (x.error) out(`             ! ${x.error}`);
          for (const c of x.console.filter((c) => c.level === 'error' || c.level === 'warning' || c.level >= 2)) out(`             console ${c.level}: ${c.message} ${c.source}`);
        }
        return;
      }
      case 'get':
        need();
        return out(await api('GET', `/api/html/${enc}`));
      case 'set': {
        need();
        const [src, ...kv] = args;
        const body = kvPatch(src && src.includes('=') && !/^(https?|file):/i.test(src) ? [src, ...kv] : kv);
        if (opts.markup) body.markup = String(opts.markup);
        else if (src === '-') body.markup = fs.readFileSync(0, 'utf8');
        else if (src && /^(https?|file):\/\//i.test(src)) body.url = src;
        else if (src && !src.includes('=')) body.file = fs.existsSync(src) ? path.resolve(src) : src;
        if (opts.on) {
          body.on = {};
          for (const o of opts.on) {
            const [shape, faces = 'all'] = String(o).split(':');
            body.on[shape] = faces === 'all' ? 'all' : faces.split(',');
          }
        }
        const r = await api('PATCH', `/api/html/${enc}`, body);
        return out(opts.json ? r : `${r.id}: ${r.kind} ${r[r.kind].length > 80 ? r[r.kind].slice(0, 80) + '…' : r[r.kind]} (${r.width}x${r.height} @${r.fps} fps)${r.on.length ? ` on ${r.on.map((o) => `${o.shape}.${o.face}`).join(' ')}` : ' (not shown yet: pm html show ' + r.id + ' <shape> <faces>)'}`);
      }
      case 'show': {
        need();
        const [shape, faces = 'all', ...kv] = args;
        if (!shape) throw new Error('Usage: html show <id> <shape> <face|all|a,b> [fit=cover rotation=90 region=x,y,w,h]');
        const content = { kind: 'html', html: id, ...regionKv(kvPatch(kv)) };
        await api('POST', `/api/shapes/${encodeURIComponent(shape)}/faces`, { faces: faces === 'all' ? 'all' : faces.split(','), content });
        return out(`${id} on ${shape} ${faces}`);
      }
      case 'send': {
        need();
        const raw = args.join(' ');
        let data = raw;
        try {
          data = JSON.parse(raw);
        } catch {}
        await api('POST', `/api/html/${enc}/message`, data);
        return out('Sent.');
      }
      case 'content': {
        need();
        const html = args[0] === '-' ? fs.readFileSync(0, 'utf8') : args.join(' ');
        await api('POST', `/api/html/${enc}/content`, { html, selector: opts.selector || 'body' });
        return out('Updated.');
      }
      case 'eval': {
        need();
        const r = await api('POST', `/api/html/${enc}/eval`, { code: args.join(' ') });
        return out(r.result);
      }
      case 'input': {
        need();
        const [type, ...rest] = args;
        const named = kvPatch(rest.filter((x) => x.includes('=')));
        const nums = rest.filter((x) => !x.includes('='));
        const body = { type, ...named };
        if (type === 'key') body.key = nums[0];
        else if (type === 'type') body.text = nums.join(' ');
        else if (type === 'scroll') Object.assign(body, { dx: +nums[0] || 0, dy: +nums[1] || 0 }, nums.length > 2 ? { x: +nums[2], y: +nums[3] } : {});
        else if (nums.length) Object.assign(body, { x: +nums[0], y: +nums[1] });
        await api('POST', `/api/html/${enc}/input`, body);
        return out('Done.');
      }
      case 'frame': {
        need();
        const file = args[0] || path.join('captures', `html-${id}-${stamp()}.png`);
        const q = opts['max-width'] ? `?maxWidth=${opts['max-width']}` : '';
        return out(await saveImage(`/api/html/${enc}/frame`, file, 'png', q));
      }
      case 'reload':
        need();
        await api('POST', `/api/html/${enc}/reload`);
        return out('Reloading.');
      case 'rm': {
        need();
        const removed = [];
        for (const x of [id, ...args]) removed.push(...(await api('DELETE', `/api/html/${encodeURIComponent(x)}`)).removed);
        return out(`Removed ${removed.join(', ')}.`);
      }
      case 'clear': {
        const r = await api('DELETE', '/api/html');
        return out(r.removed.length ? `Removed ${r.removed.join(', ')}.` : 'No HTML sources.');
      }
      default:
        throw new Error('Usage: html [list | set | show | send | content | eval | input | frame | reload | rm | clear] (see pm help)');
    }
  },
  collab: async ([sub, ...rest]) => {
    const people = (users, me) => users.map((u) => `  ${u.host ? 'host ' : u.id.padEnd(5)} ${u.name}${me && u.id === me.id ? ' (you)' : ''}${u.selection ? `  · selected ${u.selection}` : ''}`).join('\n');
    const status = (st) => {
      if (opts.json) return out(st);
      if (st.role === 'host') {
        out(`Hosting "${st.name}" · code ${st.code}`);
        out(`Others join with: ${st.addresses.length ? st.addresses.join(' or ') : `this PC's address, port ${st.port}`}`);
        out(people(st.users));
      } else if (st.role === 'guest') {
        out(`Guest of ${st.host} (${st.url})${st.connected ? '' : ' · reconnecting…'}`);
        out(people(st.users, st.me));
      } else out(`Not in a session. pm collab host starts one; pm collab hosts lists others on the network.`);
    };
    switch (sub || 'status') {
      case 'status':
        return status(await api('GET', '/api/collab'));
      case 'host':
        return status(await api('POST', '/api/collab/host', { code: opts.code !== undefined ? String(opts.code) : undefined, name: opts.name || undefined }));
      case 'stop':
        await api('POST', '/api/collab/stop');
        return out('Stopped hosting.');
      case 'kick': {
        if (!rest[0]) throw new Error('Usage: pm collab kick <person|id>');
        const r = await api('DELETE', `/api/collab/users/${encodeURIComponent(rest[0])}`);
        return out(`Removed ${r.name} (${r.removed}).`);
      }
      case 'hosts': {
        const list = await api('GET', '/api/collab/hosts?wait=2500');
        if (opts.json) return out(list);
        if (!list.length) return out('No hosts found on the network (they announce on UDP port 7780; a firewall may block it). Join by address instead.');
        for (const x of list) out(`${x.name.padEnd(24)} ${`${x.address}:${x.port}`.padEnd(22)} ${x.workspace || ''}  (${x.users} in the session)`);
        return;
      }
      case 'join': {
        let address = rest[0];
        if (!address) throw new Error('Usage: pm collab join <address[:port]|name> --code 123456 [--name Anna]');
        if (!opts.code) throw new Error('Give the session code the host shows: --code 123456');
        // A name from pm collab hosts (anything that is not an IP address is looked up first).
        if (!/^[\d.]+(:\d+)?$/.test(address)) {
          const found = (await api('GET', '/api/collab/hosts?wait=2500')).find((x) => x.name.toLowerCase() === address.toLowerCase());
          if (found) address = `${found.address}:${found.port}`;
        }
        return status(await api('POST', '/api/collab/join', { address, code: String(opts.code), name: opts.name || undefined }));
      }
      case 'leave':
        await api('POST', '/api/collab/leave');
        return out("Left the session. This app shows its own scene again.");
      case 'call': {
        const [method, json] = rest;
        if (!method) throw new Error('Usage: pm collab call <method> [json args]');
        const args = json ? JSON.parse(json) : [];
        return out(await api('POST', '/api/collab/call', { method, args: Array.isArray(args) ? args : [args] }));
      }
      default:
        throw new Error('Usage: pm collab [status | host | stop | kick | hosts | join | leave | call] (see pm help)');
    }
  },
  undo: async () => out((await api('POST', '/api/undo')).ok ? 'Undone.' : 'Nothing to undo.'),
  redo: async () => out((await api('POST', '/api/redo')).ok ? 'Redone.' : 'Nothing to redo.'),
  workspace: async () => {
    const w = await api('GET', '/api/workspace');
    if (opts.json) return out(w);
    out(`${w.name}${w.dirty ? ' (unsaved changes)' : ''}${w.path ? `  ${w.path}` : ''}`);
    if (w.recent.length) out(formatRecent(w.recent));
  },
  save: async ([file]) => {
    // The app writes the file. Resolve here so relative paths mean the CLI's folder.
    const r = await api('POST', '/api/workspace/save', { path: file ? path.resolve(file) : undefined, copyMedia: !!opts['copy-media'] });
    if (opts.json) return out(r);
    out(`Saved ${r.saved}${r.media.length ? ` (${r.media.length} media file${r.media.length > 1 ? 's' : ''} referenced)` : ''}`);
    if (r.photos && r.photos.length) out(`  ${r.photos.length} reference photo${r.photos.length > 1 ? 's' : ''} copied next to it`);
    for (const w of r.warnings) out(`  warning: ${w}`);
  },
  open: async ([file]) => {
    if (!file) throw new Error('Usage: pm open <file|N>');
    const body = /^\d+$/.test(file) && !fs.existsSync(file) ? { recent: +file } : { path: path.resolve(file) };
    const r = await api('POST', '/api/workspace/open', body);
    if (opts.json) return out(r);
    out(`Opened ${r.opened}`);
    if (r.imported.length) out(`  added to the media library: ${r.imported.join(', ')}`);
    for (const [a, b] of Object.entries(r.renamed)) out(`  media ${a} -> ${b} (name was taken by another file)`);
    for (const w of r.warnings) out(`  warning: ${w}`);
  },
  load: (a) => commands.open(a),
  recent: async ([sub]) => {
    if (sub === 'clear') {
      await api('DELETE', '/api/workspace/recent');
      return out('Cleared the recent list.');
    }
    const list = await api('GET', '/api/workspace/recent');
    if (opts.json) return out(list);
    out(list.length ? formatRecent(list) : 'No recent workspaces.');
  },
  new: async () => {
    const r = await api('POST', '/api/workspace/new', { keepProjector: !opts['clear-projector'] });
    out(`New workspace "${r.name}"${opts['clear-projector'] ? '' : ' (projector and calibration kept)'}`);
  },
  projector: async () => out(await api('GET', '/api/projector')),
  'look-at': async ([x, y, z]) => out(await api('POST', '/api/projector/look-at', { x: +x, y: +y, z: +z })),
  pattern: async ([v]) => out(await api('PATCH', '/api/settings', { testPattern: onOff(v) })),
  edges: async ([v]) => out(await api('PATCH', '/api/settings', { showEdges: onOff(v) })),
  blackout: async ([v]) => out(await api('PATCH', '/api/settings', { blackout: onOff(v) })),
  displays: async () => {
    for (const d of await api('GET', '/api/displays')) {
      out(`${d.label.padEnd(24)} id ${String(d.id).padEnd(12)} ${d.pixels.width}x${d.pixels.height} at (${d.bounds.x},${d.bounds.y})${d.primary ? ' [main]' : ''}${d.output ? ' [output]' : ''}`);
    }
  },
  output: async ([id]) => {
    const which = /^[1-9]$/.test(id) ? { number: +id } : { displayId: id };
    out(await api('POST', '/api/output', { ...which, fullscreen: !opts.windowed }));
  },
  media: async ([sub, ...files]) => {
    if (!sub) {
      const list = await api('GET', '/api/media');
      return out(list.length ? list.map((m) => `${m.name}  (${m.type}, ${Math.round(m.bytes / 1024)} KB)`).join('\n') : 'No media.');
    }
    if (sub === 'add') {
      for (const f of files) {
        const r = await api('POST', `/api/media?name=${encodeURIComponent(path.basename(f))}`, fs.readFileSync(f));
        out(`Added ${r.name}`);
      }
      return;
    }
    if (sub === 'rm') return out(await api('DELETE', `/api/media/${encodeURIComponent(files[0])}`));
    throw new Error('Usage: media [add <file...> | rm <name>]');
  },
  screenshot: async ([file]) => {
    const ext = opts.jpeg ? 'jpg' : 'png';
    file = file || path.join('captures', `output-${stamp()}.${ext}`);
    out(await saveImage('/api/screenshot', file, ext, imgQuery(opts.jpeg ? { format: 'jpeg' } : {})));
  },
  webcam: async ([sub, arg]) => {
    if (sub === 'devices') {
      const { current, devices } = await api('GET', '/api/webcam/devices');
      return out(devices.map((d, i) => `${i}: ${d.label}${d.deviceId === current ? ' [active]' : ''}\n   ${d.deviceId}`).join('\n') || 'No cameras.');
    }
    if (sub === 'use') {
      let deviceId = arg;
      if (/^\d+$/.test(arg)) deviceId = (await api('GET', '/api/webcam/devices')).devices[+arg]?.deviceId;
      return out(await api('POST', '/api/webcam', { deviceId }));
    }
    if (sub === 'lock') {
      const lock = onOff(arg || 'on');
      const r = await api('POST', '/api/webcam/lock', { lock });
      if (r.locked) return out(`Webcam ${r.locks ? r.locks.join(', ') : 'exposure'} locked${r.sticky ? ' until "pm webcam lock off"' : ''}.`);
      return out(lock ? `Could not lock: ${r.reason || 'the camera offers no manual controls here.'}` : 'Webcam unlocked (automatic exposure, white balance and focus).');
    }
    const ext = opts.png ? 'png' : 'jpg';
    const file = sub || path.join('captures', `webcam-${stamp()}.${ext}`);
    const saved = await saveImage('/api/webcam', file, ext, imgQuery(opts.png ? { format: 'png' } : {}));
    out(saved);
    // Pixel coordinates read off a scaled or cropped image are not full-frame pixels: say so.
    const sz = readImageSize(fs.readFileSync(saved));
    if (sz && (opts['max-width'] || opts.crop)) {
      out(`(${sz.width}x${sz.height}${opts.crop ? `, cropped at ${opts.crop}: add the crop's x,y to pixels read off it` : ''}${opts['max-width'] ? `; scaled: pass --image-width ${sz.width} or --image-width ${saved} with pixels read off it` : ''})`);
    }
  },
  capture: async ([dir = 'captures']) => {
    const s = stamp();
    const webcam = await saveImage('/api/webcam', path.join(dir, `webcam-${s}.jpg`), 'jpg', imgQuery());
    const output = await saveImage('/api/screenshot', path.join(dir, `output-${s}.png`), 'png', imgQuery());
    out({ webcam, output });
  },
  batch: async (files) => {
    if (!files.length) throw new Error('Usage: batch <file.json|file.txt|-> [...] [--measure]');
    const ops = [];
    for (const f of files) {
      const text = f === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(f, 'utf8');
      const t = text.trim();
      if (t.startsWith('[') || t.startsWith('{')) {
        const j = JSON.parse(t);
        ops.push(...(Array.isArray(j) ? j : j.ops || []));
      } else {
        for (const line of t.split(/\r?\n/)) if (line.trim() && !line.trim().startsWith('#')) ops.push(lineToOp(line));
      }
    }
    await runBatch(ops);
  },
  do: async (lines) => {
    if (!lines.length) throw new Error('Usage: do "<command>" "<command>" ... [--measure]');
    await runBatch(lines.map(lineToOp));
  },
  calibrate: async () => {
    const body = calibOptions();
    if (opts['dry-run']) body.apply = false;
    printCalibration(await calibRun(body));
  },
  measure: async () => printCalibration(await calibRun({ ...calibOptions(), apply: false })),
  dots: async ([v]) => {
    if (v === 'suggest') {
      const r = await api('POST', '/api/calibration/suggest-color', { apply: !!opts.apply });
      if (opts.json) return out(r);
      return out([`Suggested dot color: ${r.suggested}${r.applied ? ' (applied)' : ' (use --apply to set it)'}`, ...r.candidates.map((c) => `  ${c.color} ${c.name.padEnd(8)} score ${c.score}  signal ${c.signal}  conflict ${c.conflict}`)].join('\n'));
    }
    const dots = dotOptions();
    if (Object.keys(dots).length) await api('PATCH', '/api/calibration', { dots });
    const s = await api('PATCH', '/api/settings', { dots: onOff(v || 'on') });
    const c = await api('GET', '/api/calibration');
    out(`Dots ${s.dots ? 'on' : 'off'}: ${c.dots.cols}x${c.dots.rows}, size ${c.dots.size}, ${c.dots.color} on ${c.dots.background}`);
  },
  landmarks: async ([sub, ...args]) => {
    if (!sub) {
      const list = await api('GET', `/api/calibration/landmarks${camQ()}`);
      return out(list.length ? list.map((l) => `${l.point.padEnd(28)} u ${l.u.toFixed(4)} v ${l.v.toFixed(4)}`).join('\n') : 'No landmarks. Use "pm landmarks points" and "pm landmarks set".');
    }
    if (sub === 'points') {
      const pts = await api('GET', `/api/calibration/points${camQ()}`);
      return out(pts.map((p) => `${String(p.index).padStart(2)} ${p.name.padEnd(28)} world ${fmt(p.world)}${p.webcam !== undefined ? `  webcam ${p.webcam ? `${p.webcam.x},${p.webcam.y}` : 'behind camera'}` : ''}${p.set ? '  [set]' : ''}`).join('\n'));
    }
    if (sub === 'set') {
      const landmarks = args.map((a) => {
        const m = /^(.+)=(-?[\d.]+),(-?[\d.]+)$/.exec(a);
        if (!m) throw new Error(`Expected <point>=<x>,<y>, got "${a}"`);
        return { point: m[1], x: +m[2], y: +m[3] };
      });
      const body = { landmarks };
      if (opts.camera) body.camera = opts.camera;
      Object.assign(body, imageSize());
            const list = await api('POST', '/api/calibration/landmarks', body);
      return out(`${list.length} landmarks set${list.length < 6 ? ' (need at least 6)' : ''}.`);
    }
    if (sub === 'rm') {
      const qs = new URLSearchParams();
      if (!(args.includes('all') || !args.length)) qs.set('points', args.join(','));
      if (opts.camera) qs.set('camera', opts.camera);
      const list = await api('DELETE', `/api/calibration/landmarks${qs.toString() ? `?${qs}` : ''}`);
      return out(`${list.length} landmarks left.`);
    }
    if (sub === 'overlay') {
      const q = new URLSearchParams();
      if (opts.grid) q.set('grid', opts.grid === true ? 100 : opts.grid);
      if (opts['max-width']) q.set('maxWidth', opts['max-width']);
      if (opts.crop) q.set('crop', opts.crop);
      if (opts.snap) q.set('snap', opts.snap === true ? '1' : opts.snap);
      if (opts.camera) q.set('camera', opts.camera);
      const file = args[0] || path.join('captures', `landmarks-${stamp()}.png`);
      return out(await saveImage('/api/calibration/overlay', file, 'png', q.toString() ? `?${q}` : ''));
    }
    throw new Error('Usage: landmarks [points | set <point>=<x>,<y> ... | rm <point...|all> | overlay [file]]');
  },
  photos: async ([sub, ...args]) => {
    const show = (x) => {
      const size = x.width ? ` ${x.width}x${x.height}` : '';
      const lines = [`${x.id.padEnd(5)} ${x.linkedTo || '(not linked)'}  ${x.takenAt.replace('T', ' ').slice(0, 16)}${x.camera ? ` ${x.camera}` : ''}${size}`];
      if (x.note) lines.push(`      note: ${x.note}`);
      if (x.reading) lines.push(`      reading: ${x.reading}`);
      return lines.join('\n');
    };
    const link = () => {
      const b = {};
      if (opts.shape) b.shape = opts.shape;
      if (opts.face) b.face = opts.face;
      if (opts.surface) b.surface = opts.surface;
      if (typeof opts.note === 'string') b.note = opts.note;
      return b;
    };
    const enc = (id) => {
      if (!id) throw new Error(`Usage: pm photos ${sub} <id> ... (see pm help)`);
      return encodeURIComponent(id);
    };
    switch (sub || 'list') {
      case 'list':
      case 'ls': {
        const q = new URLSearchParams();
        for (const k of ['shape', 'face', 'surface']) if (opts[k]) q.set(k, opts[k]);
        const list = await api('GET', `/api/photos${q.toString() ? `?${q}` : ''}`);
        if (opts.json) return out(list);
        if (!list.length) return out('No reference photos. The user takes them with the Photo button on the phone camera page (pm phone).');
        return out(list.map(show).join('\n'));
      }
      case 'get': {
        const [id, file] = args;
        const x = await api('GET', `/api/photos/${enc(id)}`);
        const ext = opts['max-width'] || opts.crop ? '.jpg' : path.extname(x.file) || '.jpg';
        const q = new URLSearchParams();
        if (opts['max-width']) q.set('maxWidth', opts['max-width']);
        if (opts.crop) q.set('crop', opts.crop);
        const saved = await saveImage(`/api/photos/${enc(id)}/image`, file || path.join('captures', `photo-${id}${ext}`), ext, q.toString() ? `?${q}` : '');
        return out(`${saved}\n${show(x)}`);
      }
      case 'take': {
        const x = await api('POST', '/api/photos', { camera: opts.camera || 'main', ...link() });
        return out(opts.json ? x : `Took ${show(x)}`);
      }
      case 'add': {
        const [file] = args;
        if (!file) throw new Error('Usage: pm photos add <file> [--shape S --face F] [--note "..."]');
        const q = new URLSearchParams({ camera: 'file', ...link() });
        const x = await api('POST', `/api/photos?${q}`, fs.readFileSync(file), { contentType: 'application/octet-stream' });
        return out(opts.json ? x : `Added ${show(x)}`);
      }
      case 'note':
      case 'reading': {
        const [id, ...text] = args;
        return out(show(await api('PATCH', `/api/photos/${enc(id)}`, { [sub]: text.join(' ') })));
      }
      case 'link': {
        const [id, what] = args;
        if (!what) throw new Error('Usage: pm photos link <id> <shape[.face] | surface:ID | none>');
        let body;
        if (what === 'none') body = { shape: null, face: null, surface: null };
        else if (what.startsWith('surface:')) body = { shape: null, face: null, surface: what.slice(8) };
        else {
          const [shape, face] = what.split('.');
          body = { shape, face: face || null, surface: null };
        }
        return out(show(await api('PATCH', `/api/photos/${enc(id)}`, body)));
      }
      case 'rm':
        if (!args.length) throw new Error('Usage: pm photos rm <id ...>');
        return out(await api('DELETE', `/api/photos/${args.map(encodeURIComponent).join(',')}`));
      default:
        throw new Error('Usage: pm photos [list|get|take|add|note|reading|link|rm] (see pm help)');
    }
  },
  photo: (a) => commands.photos(a),
  phone: async () => {
    const p = await api('GET', '/api/phone');
    if (!p.enabled) return out(`Phone camera is off${p.error ? `: ${p.error}` : ''} (start the app with --phone-port <port>).`);
    const phones = p.phones || [];
    const lines = phones.length ? [`Phones (${p.connected} connected):`] : ['No phone connected.'];
    for (const x of phones) {
      lines.push(x.connected
        ? `  ${x.deviceId}  ${x.device || ''} (${x.address}) ${x.width}x${x.height} @ ${x.fps} fps, ${x.mbps} Mbit/s ${x.codec || ''}, jitter buffer ${x.jitterBufferMs ?? '?'} ms${x.mainWebcam ? ' [main webcam]' : ''}`
        : `  ${x.deviceId}  not connected (${x.state}${x.attempts > 1 ? `, ${x.attempts} attempts` : ''})${x.address ? ` from ${x.address}` : ''}`);
      if (x.connected) continue;
      // Why it does not connect (src/renderer/shared/ice.mjs): addresses both sides offered, checks.
      const { formatIce } = await import('../src/renderer/shared/ice.mjs');
      if (x.ice) lines.push(...formatIce(x.ice, { local: 'PC', remote: 'phone' }).split('\n').map((l) => `      ${l}`));
      if (x.phoneIce) lines.push('    as seen by the phone (previous attempt):', ...formatIce(x.phoneIce, { local: 'phone', remote: 'PC' }).split('\n').map((l) => `      ${l}`));
    }
    lines.push('Add a phone: open on it (same Wi-Fi), accept the certificate warning, give it a name, tap Start:');
    lines.push(...p.urls.map((u) => `  ${u}`));
    const ex = phones.find((x) => x.connected)?.id || 'iphone-abc';
    lines.push(`Use one: "pm webcam use phone:${ex}" (main webcam) or "pm cameras add ${ex} --device phone:${ex}" (extra camera). "phone" alone = first connected phone.`);
    return out(lines.join('\n'));
  },
  cameras: async ([sub, id]) => {
    if (!sub) {
      const list = await api('GET', '/api/cameras');
      return out(list.map((c) => `${c.id.padEnd(8)} ${c.source.kind === 'url' ? c.source.url : c.source.kind === 'device' ? `webcam ${c.source.label || c.source.deviceId}` : 'main webcam (config window)'}  landmarks ${c.landmarks}${c.solved ? '  [pose solved]' : ''}`).join('\n'));
    }
    if (sub === 'add') {
      if (!id) throw new Error('Usage: cameras add <id> --device <index|deviceId> | --stream <http://...>');
      let source;
      if (opts.stream) source = { kind: 'url', url: opts.stream };
      else if (opts.device !== undefined) {
        const { devices } = await api('GET', '/api/webcam/devices');
        const d = /^\d+$/.test(String(opts.device)) ? devices[+opts.device] : devices.find((x) => x.deviceId === opts.device || x.label === opts.device);
        if (!d) throw new Error(`No webcam "${opts.device}". "pm webcam devices" lists them.`);
        source = { kind: 'device', deviceId: d.deviceId, label: d.label };
      } else throw new Error('Give --device <index|deviceId> or --stream <url>');
      return out(await api('POST', '/api/cameras', { id, source }));
    }
    if (sub === 'rm') return out(await api('DELETE', `/api/cameras/${encodeURIComponent(id)}`));
    throw new Error('Usage: cameras [add <id> --device N | --stream URL | rm <id>]');
  },
  group: async ([sub, id, ...rest]) => {
    if (!sub) {
      const [groups, shapes] = await Promise.all([api('GET', '/api/groups'), api('GET', '/api/shapes')]);
      if (!groups.length) return out('No groups.');
      return out(groups.map((g) => `${g.id.padEnd(10)} pos ${fmt(g.position)} rot ${fmt(g.rotation)}  shapes: ${shapes.filter((s) => s.group === g.id).map((s) => s.id).join(', ') || '-'}`).join('\n'));
    }
    if (sub === 'create') {
      const kv = rest.filter((x) => x.includes('='));
      const ids = rest.filter((x) => !x.includes('='));
      return out(await api('POST', '/api/groups', { id, shapes: ids, ...kvPatch(kv) }));
    }
    if (sub === 'join') return out((await api('POST', `/api/groups/${encodeURIComponent(id)}/shapes`, { shapes: rest })).map((s) => s.id).join(', ') + ` joined ${id}`);
    if (sub === 'leave') return out((await api('POST', '/api/groups/none/shapes', { shapes: [id, ...rest] })).map((s) => s.id).join(', ') + ' left their group');
    if (sub === 'rm') return out(await api('DELETE', `/api/groups/${encodeURIComponent(id)}${opts['delete-shapes'] ? '?deleteShapes=1' : ''}`));
    throw new Error('Usage: group [create <id> [shape...] | join <id> <shape...> | leave <shape...> | rm <id>]');
  },
  solo: async ([id]) => {
    const s = await api('PATCH', '/api/settings', { solo: !id || id === 'off' ? null : id });
    out(s.solo ? `Solo: ${s.solo} (white), everything else black. "pm solo off" ends it.` : 'Solo off.');
  },
  mask: async ([id, v]) => {
    const s = await api('PATCH', `/api/shapes/${encodeURIComponent(id)}`, { mask: onOff(v || 'on') ? true : null });
    out(`${s.id}: ${s.mask ? 'mask (always black)' : 'normal'}`);
  },
  shelf: async ([id, ...kv]) => {
    if (!id) throw new Error('Usage: shelf <id> [width= height= depth= cols= rows= thickness= back= position.x= ...]');
    const r = await api('POST', '/api/templates/shelf', { id, ...kvPatch(kv) });
    out(`Shelf group "${r.group}" with ${r.created.length - 1} boards: ${r.created.slice(1).join(', ')}`);
  },
  overlay: async ([type, ...a]) => {
    if (!type) return out(await api('GET', '/api/overlay'));
    if (type === 'clear') return out((await api('DELETE', '/api/overlay')) && 'Overlay cleared.');
    const color = a.find((x) => /^#[0-9a-f]{6}$/i.test(x));
    const nums = a.filter((x) => x !== color);
    const n = (i) => {
      const v = parseFloat(nums[i]);
      if (!Number.isFinite(v)) throw new Error(`overlay ${type}: argument ${i + 1} must be a number`);
      return v;
    };
    let item;
    if (type === 'rect') item = { type, u0: n(0), u1: n(1), v0: n(2), v1: n(3), fill: !!opts.fill };
    else if (type === 'line') item = { type, u0: n(0), v0: n(1), u1: n(2), v1: n(3) };
    else if (type === 'grid') item = { type, cols: n(0), rows: n(1) };
    else if (type === 'point') item = { type, u: n(0), v: n(1), radius: opts.radius ? +opts.radius : undefined };
    else if (type === 'text') item = { type, u: n(0), v: n(1), text: nums.slice(2).join(' '), size: opts.size ? +opts.size : undefined };
    else throw new Error('Usage: overlay <rect|line|grid|point|text|clear> ...');
    if (color) item.color = color;
    if (opts.width) item.width = +opts.width;
    const body = { items: [item], replace: !!opts.new };
    if (opts.replace) body.mode = 'replace';
    const r = await api('POST', '/api/overlay', body);
    out(`Overlay: ${r.items.length} item(s), ${r.mode === 'replace' ? 'instead of' : 'over'} the scene.`);
  },
  scan: async ([sub, file]) => {
    if (sub === 'image') {
      const f = file || path.join('captures', `scan-${stamp()}.png`);
      return out(await saveImage('/api/scan/image', f, 'png', imgQuery()));
    }
    const body = {};
    if (opts.skip) body.skip = +opts.skip;
    if (opts.settle) body.settleMs = +opts.settle;
    if (opts.camera) body.camera = opts.camera;
    if (opts.report) body.report = true;
    if (opts['no-latency']) body.checkLatency = false;
    const r = await api('POST', '/api/scan', body);
    if (opts.json) return out(r);
    out(`Scan done in ${r.seconds} s: ${r.frames} frames, ${Math.round(r.decodedFraction * 100)}% of webcam pixels (${r.webcam.width}x${r.webcam.height}) mapped to projector pixels (${r.projector.width}x${r.projector.height}).`);
    out(`  webcam latency ${r.latencyMs === null ? 'not measured' : `${r.latencyMs} ms`}, waited ${r.settleMs} ms per frame; ${r.lateFrames.length ? `${r.lateFrames.length} late frame(s) grabbed again (${r.lateFrames.slice(0, 8).join(', ')}${r.lateFrames.length > 8 ? ', ...' : ''})` : 'no late frames'}${r.exposureDriftPct !== null ? `, brightness drift ${r.exposureDriftPct}%` : ''}`);
    if (r.quality) for (const q of r.quality) out(`  ${q.name.padEnd(5)} grabs ${q.grabs} waited ${String(q.waitedMs).padStart(5)} ms${q.changedPct !== undefined ? `  changed ${q.changedPct}% (expected ${q.expectedPct}%) crisp ${q.crispPct}%` : ''}${q.blurry ? '  blurry' : ''}`);
    for (const w of r.warnings || []) out(`  ! ${w}`);
  },
  anchor: async ([sub, ...args]) => {
    const show = (a) => `  ${a.id.padEnd(16)} ${a.shape}.${a.face}  ${a.width} x ${a.height} m${a.editing ? '  (editing on the projector)' : ''}${a.missingShape ? '  ! shape missing' : ''}`;
    if (!sub || sub === 'list') {
      const r = await api('GET', '/api/anchors');
      if (opts.json) return out(r);
      if (!r.length) return out('No anchor faces. pm anchor add <shape> --width W --height H [--depth D] (new shape) or pm anchor add <cuboid> --face front|top|left|right');
      return out(r.map(show).join('\n'));
    }
    if (sub === 'add') {
      const body = { shape: args[0] || 'anchor' };
      for (const k of ['face', 'name']) if (opts[k]) body[k] = opts[k];
      for (const k of ['width', 'height', 'depth', 'bottom', 'x', 'z']) if (opts[k] !== undefined) body[k] = +opts[k];
      const r = await api('POST', '/api/anchors', body);
      if (opts.json) return out(r);
      out(`Anchor ${r.id}: ${r.width} x ${r.height} m (${r.shape}.${r.face}). Its corners are on the projector now.`);
      return out(r.next);
    }
    if (sub === 'edit') {
      const id = args[0] === 'off' ? null : args[0];
      const r = await api('POST', '/api/anchors/edit', { id });
      if (opts.json) return out(r);
      return out(id ? `Editing ${id} on the projector: drag the square corners onto the face's real corners.` : 'Anchor editing off.');
    }
    if (sub === 'solve') {
      const body = {};
      if (opts.fix) body.fix = String(opts.fix).split(',');
      if (opts.keep) body.hide = false;
      if (opts['dry-run']) body.apply = false;
      const r = await api('POST', '/api/anchors/solve', body);
      if (opts.json) return out(r);
      const p = r.projector;
      out(`Projector from ${r.anchors} anchor face(s)${r.applied ? '' : ' (not applied)'}: corners fit to ${r.error.rms} px rms, ${r.error.max} px max.`);
      out(`  position (${p.position.x}, ${p.position.y}, ${p.position.z}) rotation (${p.rotation.x}, ${p.rotation.y}, ${p.rotation.z}) fov ${p.fov} lens shift ${p.lensShift.y}; solved ${r.solved.join(', ')}`);
      for (const [id, e] of Object.entries(r.maxErrorPxPerAnchor)) out(`  ${id}: worst corner ${e} px`);
      for (const w of r.warnings) out(`  ! ${w}`);
      return;
    }
    if (sub === 'camera') {
      const body = {};
      if (opts['camera-fov']) body.cameraFov = +opts['camera-fov'];
      if (opts['dry-run']) body.apply = false;
      const r = await api('POST', '/api/anchors/camera', body);
      if (opts.json) return out(r);
      const c = r.webcam;
      out(`Webcam pose from ${r.scanPoints} scan points on the anchor faces: ${r.error.median} px median${r.applied ? '' : ' (not applied)'}.`);
      out(`  position (${c.position.x}, ${c.position.y}, ${c.position.z}) rotation (${c.rotation.x}, ${c.rotation.y}, ${c.rotation.z}) fov ${c.fov}`);
      for (const w of r.warnings) out(`  ! ${w}`);
      return;
    }
    throw new Error(`Unknown: anchor ${sub} (list, add, edit, solve, camera)`);
  },
  automap: async ([sub, ...args]) => {
    if (sub === 'image') return out(await saveImage('/api/automap/image', args[0] || path.join('captures', `automap-${stamp()}.png`), 'png', imgQuery()));
    const fmt = (sh) => (sh.type === 'cylinder' ? `cylinder r ${sh.radius} h ${sh.height}` : `box ${sh.size.x} x ${sh.size.y} x ${sh.size.z} yaw ${sh.rotation.y}`);
    const pos = (p) => `(${p.x}, ${p.y}, ${p.z})`;
    if (sub === 'apply') {
      const body = { names: {}, ids: {}, types: {} };
      for (const a of args) {
        const m = /^([^=]+)=(.*)$/.exec(a);
        if (!m) throw new Error(`Expected obj1=Name, got "${a}"`);
        body.names[m[1]] = m[2];
        body.ids[m[1]] = m[2].toLowerCase().replace(/[^\w]+/g, '-').replace(/^-|-$/g, '') || m[1];
      }
      if (opts.drop) body.drop = String(opts.drop).split(',');
      if (opts.types) for (const t of String(opts.types).split(',')) { const [k, v] = t.split('='); body.types[k] = v === 'box' ? 'cuboid' : v; }
      if (opts.keep) body.keep = true;
      if (opts['no-walls']) body.walls = false;
      if (opts['no-refine']) body.refine = false;
      const r = await api('POST', '/api/automap/apply', body);
      if (opts.json) return out(r);
      out(`Applied${r.posesApplied ? ' the projector and webcam poses and' : ''} ${r.added.length} shape(s)${r.removed ? `, replacing ${r.removed} old one(s)` : ''} (one undo step): ${r.added.map((a) => a.id).join(', ')}`);
      for (const f of r.refined) out(`  ${f.id}: fit ${f.beforeMm} -> ${f.afterMm} mm${f.applied ? '' : ' (kept the proposal)'}`);
      for (const w of r.warnings) out(`  ! ${w}`);
      return;
    }
    let r;
    if (sub === 'show') r = await api('GET', '/api/automap');
    else {
      if (sub) throw new Error(`Unknown: automap ${sub} (automap [--self], automap show, automap image, automap apply)`);
      const body = {};
      if (opts.self) body.self = true;
      if (opts.scan) body.scan = true;
      if (opts['projector-height']) body.projectorHeight = +opts['projector-height'];
      if (opts['camera-height']) body.cameraHeight = +opts['camera-height'];
      if (opts['camera-fov']) body.cameraFov = +opts['camera-fov'];
      if (opts.step) body.step = +opts.step;
      if (opts.camera) body.camera = opts.camera;
      r = await api('POST', '/api/automap', body);
    }
    if (opts.json) return out(r);
    const sc = r.selfCalibration;
    out(`Poses from ${r.source === 'scan' ? `the scan (self-calibrated: rays agree to ${sc.errorPx} px, ${Math.round(sc.inlierFraction * 100)}% consistent, scale from ${sc.scaleFrom})` : 'the existing calibration'}${r.seconds !== undefined ? `, ${r.points} points in ${r.seconds} s` : ''}.`);
    if (r.source === 'scan') out(`  projector at ${pos(r.poses.projector.position)} rot ${pos(r.poses.projector.rotation)} fov ${r.poses.projector.fov}; webcam at ${pos(r.poses.camera.position)}`);
    for (const o of r.objects) out(`  ${o.id.padEnd(6)} #${o.label}  ${fmt(o.shape).padEnd(34)} at ${pos(o.shape.position)}  fit ${o.rmsMm} mm${o.alternative ? ` (${o.alternative.type} ${o.alternative.rmsMm} mm)` : ''}  webcam ${o.webcam.x},${o.webcam.y}${o.notes.length ? `\n         ! ${o.notes.join('; ')}` : ''}`);
    for (const w of r.walls) out(`  ${w.id.padEnd(6)} ${w.label.padEnd(3)} wall ${w.shape.size.x} m wide, ${w.shape.size.y} m high at ${pos(w.shape.position)} yaw ${w.shape.rotation.y}`);
    for (const w of r.warnings || []) out(`  ! ${w}`);
    out('Next: pm automap image, then pm automap apply obj1=Name obj2=Name [--drop obj3] [--types obj2=cylinder].');
  },
  reconstruct: async () => {
    const body = {};
    if (opts.step) body.step = +opts.step;
    if (opts['max-gap']) body.maxGap = +opts['max-gap'];
    if (opts.tolerance) body.tolerance = +opts.tolerance;
    const r = await api('POST', '/api/reconstruct', body);
    if (opts.json) return out(r);
    out(`Measured ${r.points} points from camera ${r.camera} (${r.rejected} rejected, rays meet within ${r.medianGapMm} mm), ${r.onFloor} on the floor, ${r.unmodeled} not on any shape.`);
    printDeviation(r);
  },
  deviation: async (ids) => {
    const q = new URLSearchParams();
    if (ids.length) q.set('shapes', ids.join(','));
    if (opts.tolerance) q.set('tolerance', opts.tolerance);
    const r = await api('GET', `/api/reconstruct/deviation?${q}`);
    if (opts.json) out(r);
    else printDeviation(r);
    if (opts.image) out(await saveImage('/api/reconstruct/image', opts.image === true ? path.join('captures', `deviation-${stamp()}.png`) : opts.image, 'png', imgQuery()));
  },
  surfaces: async ([sub, ...args]) => {
    const enc = (id) => encodeURIComponent(id);
    const content = (f) => (f.kind === 'color' ? f.color : f.kind === 'media' ? `media ${f.media}` : f.kind === 'html' ? `html ${f.html}` : 'off');
    const list = (rows) => {
      if (opts.json) return out(rows);
      if (!rows.length) return out('No surfaces. pm scan, then pm surfaces detect.');
      out(rows.map((su, k) => {
        const src = su.source || {};
        const kind = su.bend ? 'curved' : su.corners ? (su.outline.length === 4 ? 'plane' : 'region') : 'polygon';
        return `${String(k + 1).padStart(2)} ${su.id.padEnd(14)} ${kind.padEnd(7)} ${(su.name || '').padEnd(10)} ${content(su.face).padEnd(16)} ${su.visible ? '' : '(hidden) '}${su.mask ? '(mask) ' : ''}${src.centroid ? `camera ${src.centroid.join(',')} bbox ${src.bbox.join(',')} ${src.areaPct}%${src.planarRmsPx !== null && src.planarRmsPx !== undefined ? ` planar ${src.planarRmsPx}px` : ''}` : ''}${su.corners ? '' : ' (no corners)'}`;
      }).join('\n'));
    };
    const saveB64 = (b64, f) => {
      fs.mkdirSync(path.dirname(path.resolve(f)), { recursive: true });
      fs.writeFileSync(f, Buffer.from(b64, 'base64'));
      return path.resolve(f);
    };
    const pt = (a) => {
      const m = /^(-?[\d.]+),(-?[\d.]+)$/.exec(a || '');
      if (!m) throw new Error(`Expected <x>,<y>, got "${a}"`);
      return [+m[1], +m[2]];
    };
    if (!sub) return list(await api('GET', '/api/surfaces'));
    if (sub === 'detect') {
      const body = { replace: !opts.keep, image: !!opts.image };
      if (opts.color) body.color = +opts.color;
      if (opts['min-area']) body.minArea = +opts['min-area'];
      if (opts.crease) body.crease = +opts.crease;
      if (opts['depth-jump']) body.depthJump = +opts['depth-jump'];
      if (opts.step) body.step = +opts.step;
      const r = await api('POST', '/api/surfaces/detect', body);
      if (opts.json) return out(r);
      out(`Found ${r.surfaces.length} surfaces in ${r.seconds} s.`);
      list(await api('GET', '/api/surfaces'));
      if (r.image) out(`  image ${saveB64(r.image, opts.image === true ? path.join('captures', `surfaces-${stamp()}.png`) : opts.image)}`);
      return;
    }
    if (sub === 'image') {
      const f = args[0] || path.join('captures', `surfaces-${stamp()}.png`);
      return out(await saveImage('/api/surfaces/image', f, 'png', imgQuery()));
    }
    if (sub === 'at') {
      const [x, y] = pt(args[0]);
      return out(await api('POST', '/api/surfaces/at', { x, y, ...imageSize() }));
    }
    if (sub === 'add') {
      const [id, ...pts] = args;
      const r = await api('POST', '/api/surfaces', { id, polygon: pts.map(pt), ...imageSize() });
      return out(`Added ${r.id}: ${r.points} outline points${r.corners ? ', content corners from the 4 points' : ''}.`);
    }
    const units = () => {
      const u = opts.units || 'px';
      if (!['px', 'uv', 'camera'].includes(u)) throw new Error('--units must be px, uv or camera');
      return { units: u, ...(u === 'camera' ? imageSize() : {}) };
    };
    if (sub === 'plane' || sub === 'poly' || sub === 'curve') {
      const [id, ...pts] = args;
      const kind = { plane: 'quad', poly: 'polygon', curve: 'curved' }[sub];
      const body = { id, kind, points: pts.map(pt), ...units(), ...(opts.mask ? { mask: true } : {}) };
      if (opts.bend) body.bend = pt(opts.bend);
      const su = await api('POST', '/api/surfaces/draw', body);
      return out(`Added ${su.id} (${sub === 'poly' ? `polygon, ${su.outline.length} points` : sub === 'curve' ? 'curved plane' : 'plane'}${su.mask ? ', mask' : ''}). pm surfaces points ${su.id} shows it in projector pixels.`);
    }
    const showPoints = async (su) => {
      if (opts.json) return out(su);
      const { output } = await api('GET', '/api/warp');
      const W = output ? output.width : 1920;
      const H = output ? output.height : 1080;
      const px = (q) => `${Math.round(q[0] * W * 10) / 10},${Math.round(q[1] * H * 10) / 10}`;
      const lines = [`${su.id} (projector pixels of ${W}x${H}):`];
      if (!su.bend) lines.push(`  outline ${su.outline.map((q, i) => `p${i} ${px(q)}`).join('  ')}`);
      if (su.corners) lines.push(`  corners ${['tl', 'tr', 'br', 'bl'].map((n, i) => `${n} ${px(su.corners[i])}`).join('  ')}`);
      if (su.bend) lines.push(`  bend ${px(su.bend)} (the outline follows the corners and the bend)`);
      out(lines.join('\n'));
    };
    if (sub === 'points') return showPoints(await api('GET', `/api/surfaces/${enc(args[0])}`));
    if (sub === 'move') {
      const [id, ...rest] = args;
      const moves = [];
      let cur = null;
      for (const a of rest) {
        if (a.includes('=')) {
          if (!cur) throw new Error(`Name the point first: surfaces move ${id} tl dx=-4`);
          Object.assign(cur, kvPatch([a]));
        } else moves.push((cur = { point: a }));
      }
      if (!moves.length) throw new Error('Usage: surfaces move <id> <point> dx= dy= | x= y= [...]');
      return showPoints(await api('POST', `/api/surfaces/${enc(id)}/move`, { moves }));
    }
    if (sub === 'bend') {
      const [id, at] = args;
      if (at === 'off') return showPoints(await api('PATCH', `/api/surfaces/${enc(id)}`, { bend: null }));
      const [x, y] = pt(at);
      return showPoints(await api('POST', `/api/surfaces/${enc(id)}/move`, { moves: [{ point: 'bend', x, y }] }));
    }
    if (sub === 'front') {
      const list = await api('GET', '/api/surfaces');
      const su = list.find((x) => x.id === args[0]);
      if (!su) throw new Error(`No surface "${args[0]}"`);
      await api('POST', '/api/surfaces', { replace: true, surfaces: [...list.filter((x) => x.id !== su.id), su] });
      return out(`${su.id} is drawn last (on top).`);
    }
    if (sub === 'rename') return out(`Renamed to ${(await api('PATCH', `/api/surfaces/${enc(args[0])}`, { id: args[1] })).id}.`);
    if (sub === 'rm') return out(await api('DELETE', args[0] === 'all' ? '/api/surfaces' : `/api/surfaces?ids=${args.map(enc).join(',')}`));
    if (sub === 'merge') {
      const r = await api('POST', '/api/surfaces/merge', { ids: args });
      return out(`Merged ${r.merged.join(', ')} into ${r.into}.`);
    }
    if (sub === 'face') {
      const [id, kind, value, ...kv] = args;
      const face = { kind };
      if (kind === 'color') face.color = value;
      else if (kind === 'media') face.media = value;
      else if (kind === 'html') face.html = value;
      else if (kind !== 'off') throw new Error('Kind must be color, media, html or off');
      else if (value) kv.unshift(value);
      Object.assign(face, regionKv(kvPatch(kv)));
      const ids = id === 'all' ? (await api('GET', '/api/surfaces')).map((x) => x.id) : id.split(',');
      for (const x of ids) await api('PATCH', `/api/surfaces/${enc(x)}`, { face });
      return out(`Content set on ${ids.join(', ')}.`);
    }
    if (sub === 'edit') {
      const id = args[0];
      await api('PATCH', '/api/settings', { surfaceEdit: !id || id === 'off' ? null : id, ...(id && id !== 'off' ? { warpEdit: false, shapeEdit: null } : {}) });
      return out(!id || id === 'off' ? 'Surface editing off.' : `Editing ${id} on the projector: drag the round points (outline) and squares (content corners); Esc when done.`);
    }
    if (sub === 'mask') return out(await api('PATCH', `/api/surfaces/${enc(args[0])}`, { mask: onOff(args[1] || 'on') }));
    if (sub === 'hide' || sub === 'show') return out(await api('PATCH', `/api/surfaces/${enc(args[0])}`, { visible: sub === 'show' }));
    throw new Error('Usage: surfaces [plane | poly | curve | points | move | bend | front | detect | image | at | add | rename | rm | merge | face | edit | mask | hide | show]');
  },
  reshape: async ([id, sub, ...args]) => {
    if (!id) throw new Error('Usage: reshape <shape> [edit on|off | move <corner> dx= dy= dz= | move <corner> px= py= | set <corner> x= y= z= | reset [corner]]');
    const url = `/api/shapes/${encodeURIComponent(id)}`;
    const show = (r) => {
      if (opts.json) return out(r);
      const f = (v) => (v >= 0 ? ' ' : '') + v.toFixed(4);
      const lines = r.corners.map((c) => {
        const mv = c.moved.x || c.moved.y || c.moved.z ? `moved ${f(c.moved.x)} ${f(c.moved.y)} ${f(c.moved.z)}` : 'not moved'.padEnd(29);
        const px = c.projector ? `  projector ${c.projector.x},${c.projector.y}` : r.output ? '  behind the projector' : '';
        return `  ${String(c.index)} ${c.name.padEnd(19)} ${mv}  world ${f(c.world.x)} ${f(c.world.y)} ${f(c.world.z)}${px}`;
      });
      const pts = (r.points || []).map((q) => {
        const px = q.projector ? `  projector ${q.projector.x},${q.projector.y}` : r.output ? '  behind the projector' : '';
        return `  ${q.name.padEnd(21)} local ${f(q.local.x)} ${f(q.local.y)} ${f(q.local.z)}  world ${f(q.world.x)} ${f(q.world.y)} ${f(q.world.z)}${px}`;
      });
      // Polygons are edited by their vertices; their corners only show when a reshape moved them.
      const corners = r.points && r.points[0].kind === 'vertex' && !r.reshaped ? [] : lines;
      out([`${r.id}: ${r.reshaped ? 'reshaped' : 'not reshaped'}${r.editing ? ', dots shown for dragging' : ''} (meters, shape axes${r.output ? `; projector pixels of ${r.output.width}x${r.output.height}` : ''}):`, ...corners, ...(pts.length ? [`${r.points[0].kind === 'vertex' ? 'Vertices' : 'Bend point'} (move ${r.points[0].kind === 'vertex' ? 'v0, v1, ...' : 'bend'} like a corner):`, ...pts] : [])].join('\n'));
    };
    if (!sub) return show(await api('GET', `${url}/cage`));
    if (sub === 'edit') return show(await api('POST', `${url}/reshape`, { edit: onOff(args[0] || 'on') }));
    if (sub === 'reset') {
      if (!args.length) return show(await api('POST', `${url}/reshape`, { reset: true }));
      return show(await api('POST', `${url}/reshape`, { moves: args.map((corner) => ({ corner, reset: true })) }));
    }
    if (sub === 'move' || sub === 'set') {
      const moves = [];
      let cur = null;
      for (const a of args) {
        if (a.includes('=')) {
          if (!cur) throw new Error(`Name the corner first: reshape ${id} ${sub} top-front-left ${sub === 'set' ? 'y=0.3' : 'dx=0.01'}`);
          Object.assign(cur, kvPatch([a]));
        } else moves.push((cur = { corner: a }));
      }
      if (!moves.length) throw new Error(`Usage: reshape ${id} ${sub} <corner> ${sub === 'set' ? 'x= y= z=' : 'dx= dy= dz= | px= py='}`);
      for (const m of moves) {
        const keys = Object.keys(m).filter((k) => k !== 'corner');
        const allowed = sub === 'set' ? ['x', 'y', 'z'] : ['dx', 'dy', 'dz', 'px', 'py'];
        const bad = keys.filter((k) => !allowed.includes(k));
        if (bad.length) throw new Error(`reshape ${sub} takes ${allowed.join(', ')} (got ${bad.join(', ')})`);
      }
      return show(await api('POST', `${url}/reshape`, { moves }));
    }
    throw new Error('Usage: reshape <shape> [edit on|off | move ... | set ... | reset [corner]]');
  },
  warp: async ([sub, ...args]) => {
    const show = (r) => {
      if (opts.json) return out(r);
      if (!r.warp) return out(`No warp${r.editing ? ' (editing on the projector)' : ''}. "pm warp edit on" to drag the corners on the projector.`);
      const w = r.warp;
      const px = (p) => (r.output ? `${Math.round(p[0] * r.output.width)},${Math.round(p[1] * r.output.height)}` : `${p[0]},${p[1]}`);
      const rows = [];
      for (let j = 0; j <= w.rows; j++) rows.push('  ' + w.points.slice(j * (w.cols + 1), (j + 1) * (w.cols + 1)).map(px).join('  '));
      out([`Warp ${w.cols}x${w.rows} ${w.enabled ? (r.active ? 'active' : 'enabled, no distortion') : 'disabled'}${r.editing ? ', editing on the projector' : ''}${r.output ? ` (output pixels of ${r.output.width}x${r.output.height})` : ''}:`, ...rows].join('\n'));
    };
    if (!sub) return show(await api('GET', '/api/warp'));
    if (sub === 'edit') {
      const on = onOff(args[0] || 'on');
      await api('PATCH', '/api/settings', { warpEdit: on, ...(on ? { surfaceEdit: null, shapeEdit: null } : {}) });
      return show(await api('GET', '/api/warp'));
    }
    if (sub === 'on' || sub === 'off') return show(await api('PATCH', '/api/warp', { enabled: sub === 'on' }));
    if (sub === 'reset') return show(await api('POST', '/api/warp/reset', {}));
    if (sub === 'rm') return show(await api('DELETE', '/api/warp'));
    if (sub === 'grid') {
      const m = /^(\d+)x(\d+)$/.exec(args[0] || '');
      if (!m) throw new Error('Usage: warp grid <cols>x<rows>, e.g. warp grid 1x1 (corner pin) or 4x4');
      return show(await api('PATCH', '/api/warp', { cols: +m[1], rows: +m[2] }));
    }
    if (sub === 'move') {
      const moves = [];
      let cur = null;
      for (const a of args) {
        if (a.includes('=')) {
          if (!cur) throw new Error('Name the point first: warp move tl dx=-4');
          Object.assign(cur, kvPatch([a]));
        } else {
          cur = { point: /^\d+,\d+$/.test(a) ? a.split(',').map(Number) : /^\d+$/.test(a) ? +a : a };
          moves.push(cur);
        }
      }
      return show(await api('POST', '/api/warp/move', { moves }));
    }
    throw new Error('Usage: warp [edit on|off | grid CxR | move ... | on | off | reset]');
  },
  lens: async ([sub]) => {
    const camera = opts.camera || 'main';
    const board = {};
    for (const k of ['cols', 'rows', 'square']) if (opts[k]) board[k] = +opts[k];
    const showLens = (r) => {
      if (!r.lens) return `Camera ${r.camera}: no lens calibration.${r.session ? ` ${r.session.views} views collected (${Math.round(r.session.coverage * 100)}% of the image).` : ''}`;
      const l = r.lens;
      return `Camera ${r.camera}: lens calibrated${l.date ? ` ${l.date}` : ''}${l.views ? ` from ${l.views} views` : ''}${l.rms !== undefined ? `, ${l.rms} px rms` : ''}${l.coverage !== undefined ? `, ${Math.round(l.coverage * 100)}% of the image covered` : ''}.\n  fx ${l.fx} fy ${l.fy} cx ${l.cx} cy ${l.cy} (${l.width}x${l.height}), k1 ${l.k1} k2 ${l.k2} p1 ${l.p1} p2 ${l.p2} k3 ${l.k3}\n  Corrects up to ${r.distortion.maxShiftPx} px at the image edges; undistorted vertical fov ${r.fov}°.${r.session ? `\n  Session: ${r.session.views} views collected.` : ''}`;
    };
    if (!sub) {
      const r = await api('GET', `/api/lens?camera=${encodeURIComponent(camera)}`);
      return out(opts.json ? r : showLens(r));
    }
    if (sub === 'capture') {
      const body = { camera, ...board, count: +(opts.count || 1), image: !!opts.image };
      if (opts.interval) body.interval = +opts.interval;
      if (opts.timeout) body.timeout = +opts.timeout;
      const r = await api('POST', '/api/lens/capture', body);
      if (r.image) {
        const f = opts.image === true ? path.join('captures', `lens-${stamp()}.png`) : opts.image;
        fs.mkdirSync(path.dirname(path.resolve(f)), { recursive: true });
        fs.writeFileSync(f, Buffer.from(r.image, 'base64'));
        r.image = path.resolve(f);
      }
      if (opts.json) return out(r);
      return out(`${r.added} new view(s) in ${r.tries} tries, ${r.views} in total, ${Math.round(r.coverage * 100)}% of the ${r.frame.width}x${r.frame.height} image covered (board ${r.board.cols}x${r.board.rows} inner corners, ${r.board.square} per square).${r.hint ? `\n  ${r.hint}` : ''}${r.image ? `\n  image ${r.image}` : ''}`);
    }
    if (sub === 'solve') {
      const r = await api('POST', '/api/lens/solve', { camera, apply: !opts['dry-run'], k3: !!opts.k3 });
      if (opts.json) return out(r);
      return out([`Lens of ${r.camera}: ${r.lens.rms} px rms over ${r.lens.views} views (${r.model}), corrects up to ${r.distortion.maxShiftPx} px at the edges, fov ${r.fov}°. ${r.applied ? 'Applied: frames are undistorted now. Landmarks were moved with it; run pm calibrate again.' : 'Not applied (--dry-run).'}`, ...r.warnings.map((w) => `  ! ${w}`)].join('\n'));
    }
    if (sub === 'reset') return out((await api('POST', '/api/lens/reset', { camera })) && 'Collected views dropped.');
    if (sub === 'rm') {
      const r = await api('DELETE', `/api/lens?camera=${encodeURIComponent(camera)}`);
      return out(r.removed ? 'Lens removed; frames are no longer undistorted.' : 'No lens to remove.');
    }
    throw new Error('Usage: lens [capture | solve | reset | rm]');
  },
  mode: async ([sub, ...args]) => {
    const show = (m) => {
      if (opts.json) return out(m);
      const lines = [`Mapping mode: ${m.mode} (${m.label})`, `  ${m.summary}`, `  Recipe: ${m.recipe}`];
      if (m.budget) lines.push(`  Budget: ${m.budget.minutes} min, ${m.budget.rounds} measure/fit rounds`);
      if (m.run) lines.push(`  Run: started ${m.run.startedAt}, ${m.run.elapsedMinutes} min elapsed${m.run.remainingMinutes !== undefined ? `, ${m.run.remainingMinutes} min left${m.run.overBudget ? ' (OVER BUDGET: stop and report to the user now)' : ''}` : ''}`);
      out(lines.join('\n'));
    };
    if (!sub || sub === 'get') return show(await api('GET', '/api/mapping'));
    if (sub === 'list') {
      const m = await api('GET', '/api/mapping');
      if (opts.json) return out(m.modes);
      return out(m.modes.map((x) => `${x.id === m.mode ? '*' : ' '} ${x.id.padEnd(16)} ${x.label}\n                   ${x.summary}`).join('\n'));
    }
    if (sub === 'set') {
      const [id, ...kv] = args;
      if (!id) throw new Error('Usage: mode set <id> [minutes=N rounds=N]');
      const p = kvPatch(kv);
      const body = { mode: id };
      if (p.minutes !== undefined || p.rounds !== undefined) body.budget = { ...(p.minutes !== undefined ? { minutes: p.minutes } : {}), ...(p.rounds !== undefined ? { rounds: p.rounds } : {}) };
      return show(await api('PATCH', '/api/mapping', body));
    }
    if (sub === 'start') return show(await api('POST', '/api/mapping/run', { action: 'start' }));
    if (sub === 'stop') {
      const r = await api('POST', '/api/mapping/run', { action: 'stop' });
      return out(r.elapsedMinutes !== undefined ? `Run stopped after ${r.elapsedMinutes} min.` : 'No run was started.');
    }
    throw new Error('Usage: mode [list | set <id> | start | stop]');
  },
  fit: async ([id, ...kv]) => {
    if (id === 'all') {
      const st = await api('GET', '/api/state');
      const ids = st.shapes.filter((s) => s.visible && !s.mask).map((s) => s.id);
      const rows = [];
      for (const sid of ids) {
        try {
          const r = await api('POST', '/api/fit', { shape: sid, apply: !opts['dry-run'] });
          rows.push(r);
          if (!opts.json) out(`${sid.padEnd(14)} ${String(r.before.rmsMm).padStart(6)} -> ${String(r.after.rmsMm).padStart(6)} mm rms (${r.after.usedPoints} points)${r.applied ? ' applied' : ''}`);
        } catch (err) {
          rows.push({ shape: sid, error: err.message });
          if (!opts.json) out(`${sid.padEnd(14)} skipped: ${err.message}`);
        }
      }
      if (opts.json) out(rows);
      return;
    }
    const p = kvPatch(kv);
    const body = { shape: id, apply: !opts['dry-run'] };
    if (p.params) body.params = String(p.params).split(',');
    if (opts.profile) body.profile = +opts.profile;
    if (opts.tolerance) body.tolerance = +opts.tolerance;
    if (opts.margin) body.margin = +opts.margin;
    const r = await api('POST', '/api/fit', body);
    if (opts.json) return out(r);
    out(`${id}: ${r.before.rmsMm} mm rms -> ${r.after.rmsMm} mm rms over ${r.after.usedPoints} points (median ${r.after.medianMm} mm, 90% within ${r.after.p90Mm} mm)${r.after.coversBackground !== undefined ? `, covers background at ${r.before.coversBackground} -> ${r.after.coversBackground} rays` : ''}. ${r.applied ? 'Applied (pm undo reverts).' : opts['dry-run'] ? 'Not applied (--dry-run).' : 'Not applied (no improvement).'}`);
    for (const [k, v] of Object.entries(r.values)) out(`  ${k} = ${JSON.stringify(v)}`);
  },
  scanmesh: async ([shape, ...kv]) => {
    const p = kvPatch(shape && shape.includes('=') ? [shape, ...kv] : kv);
    const body = { ...p };
    if (shape && !shape.includes('=')) body.shape = shape;
    if (opts.crop) {
      const [x, y, width, height] = String(opts.crop).split(',').map(Number);
      body.crop = { x, y, width, height };
    }
    Object.assign(body, imageSize());
    if (opts.keep) body.hide = false;
    if (opts.smooth) body.smooth = +opts.smooth;
    if (opts.jump) body.jump = +opts.jump;
    const r = await api('POST', '/api/reconstruct/mesh', body);
    out(`Added ${r.id}: ${r.triangles} triangles from ${r.points} measured points, model ${r.model}, position ${fmt(r.position)}${r.hidden ? `; ${r.hidden} is hidden now` : ''}.`);
  },
  points: async ([file]) => {
    const q = opts.shape ? `?shape=${encodeURIComponent(opts.shape)}` : '';
    const buf = await api('GET', `/api/reconstruct/points${q}`, undefined, { raw: true });
    const f = file || path.join('captures', `points-${stamp()}.ply`);
    fs.mkdirSync(path.dirname(path.resolve(f)), { recursive: true });
    fs.writeFileSync(f, buf);
    out(path.resolve(f));
  },
  lookup: async (args) => {
    const points = args.map((a) => {
      const m = /^(-?[\d.]+),(-?[\d.]+)$/.exec(a);
      if (!m) throw new Error(`Expected <x>,<y>, got "${a}"`);
      return { x: +m[1], y: +m[2] };
    });
    const body = { points };
    Object.assign(body, imageSize());
    if (opts.radius) body.radius = +opts.radius;
    const res = await api('POST', '/api/scan/lookup', body);
    if (opts.json) return out(res);
    const r = res.points;
    out(`Webcam pixels in a ${res.image.width}x${res.image.height} image${res.image.assumed ? ' (the full webcam frame; --image-width for another image)' : ''}:`);
    out(r.map((p) => `${p.x},${p.y} -> ${p.projector ? `projector ${p.projector.x},${p.projector.y}  u ${p.projector.u} v ${p.projector.v}  (±${p.projector.precisionPx / 2} px)` : 'not lit by the projector / not decoded'}`).join('\n'));
  },
  solve: async ([target]) => {
    if (!['projector', 'webcam'].includes(target) || !opts.points) throw new Error('Usage: solve <projector|webcam> --points <file.json> [--fov DEG] [--dry-run]');
    const j = JSON.parse(fs.readFileSync(opts.points, 'utf8'));
    const body = { target, ...(Array.isArray(j) ? { points: j } : j) };
    if (opts.fov) body.fov = +opts.fov;
    if (opts['fov-range']) body.fovRange = String(opts['fov-range']).split(',').map(Number);
    if (opts.fix) body.fix = String(opts.fix).split(',');
    Object.assign(body, imageSize());
    if (opts['dry-run']) body.apply = false;
    if (opts.camera) body.camera = opts.camera;
    const r = await api('POST', '/api/solve', body);
    if (opts.json) return out(r);
    const v = r[target];
    const f = (o, d = 4) => `(${[o.x, o.y, o.z].filter((x) => x !== undefined).map((x) => +x.toFixed(d)).join(', ')})`;
    out([
      `Solved ${target} (${r.applied ? 'applied, pm undo reverts' : 'not applied'}): error ${r.error.rms} px rms, max ${r.error.max}, ${r.error.inliers}/${r.error.points} points agree`,
      `  pos ${f(v.position)} rot ${f(v.rotation, 3)} fov ${v.fov}${r.fovRange ? ` (allowed ${r.fovRange.map((x) => x.toFixed(2)).join('-')})` : ''} lensShift ${f(v.lensShift)}`,
      `  per point: ${r.points.map((p) => `${p.index}:${p.errorPx}${p.inlier ? '' : '!'}`).join(' ')}`,
    ].join('\n'));
  },
  raw: async ([method, p, body]) => out(await api(method.toUpperCase(), p, body ? JSON.parse(body) : undefined)),
};

// ---------- batch / calibration helpers ----------
// Turn one CLI command line into a batch operation.
function splitLine(line) {
  const parts = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) parts.push(m[1] ?? m[2] ?? m[3]);
  return parts;
}
function lineToOp(line) {
  const [c, id, ...kv] = splitLine(line.trim());
  switch (c) {
    case 'add':
      return { op: 'add', ...kvPatch(kv), type: id };
    case 'set':
      if (id === 'projector') return { op: 'projector', ...kvPatch(kv) };
      if (id === 'settings') return { op: 'settings', ...kvPatch(kv) };
      if (id === 'calibration') return { op: 'calibration', ...kvPatch(kv) };
      return { op: 'patch', id, ...kvPatch(kv) };
    case 'nudge': {
      const values = {};
      for (const pair of kv) {
        const [k, d] = pair.split('=');
        values[k] = parseFloat(d);
      }
      return { op: 'nudge', id, values };
    }
    case 'rm':
      return { op: 'remove', id };
    case 'mask':
      return { op: 'patch', id, mask: kv[0] === 'off' ? null : true };
    case 'group': {
      const [gid, ...more] = kv;
      if (id === 'create') return { op: 'group', id: gid, shapes: more.filter((x) => !x.includes('=')), ...kvPatch(more.filter((x) => x.includes('='))) };
      if (id === 'join') return { op: 'joinGroup', id: gid, shapes: more };
      if (id === 'leave') return { op: 'leaveGroup', shapes: [gid, ...more] };
      if (id === 'rm') return { op: 'removeGroup', id: gid };
      throw new Error(`Unknown group line "${line}"`);
    }
    case 'face': {
      const [faces, kind, value, ...rest] = kv;
      const content = { kind };
      if (kind === 'color') content.color = value;
      else if (kind === 'media') content.media = value;
      else if (kind === 'html') content.html = value;
      else if (value) rest.unshift(value);
      Object.assign(content, regionKv(kvPatch(rest)));
      return { op: 'faces', id, faces: faces === 'all' ? 'all' : faces.split(','), content };
    }
    case 'html': {
      // html set <id> <url|file> [k=v] and html rm <id> (markup: use a JSON batch file)
      const [sid, src, ...more] = kv;
      if (id === 'rm') return { op: 'removeHtml', id: sid };
      if (id === 'set') {
        const body = kvPatch(src && src.includes('=') && !/^(https?|file):/i.test(src) ? [src, ...more] : more);
        if (src && /^(https?|file):\/\//i.test(src)) body.url = src;
        else if (src && !src.includes('=')) body.file = fs.existsSync(src) ? path.resolve(src) : src;
        return { op: 'html', id: sid, ...body };
      }
      throw new Error(`Batch html lines are "html set <id> <url|file> [k=v]" or "html rm <id>"; got "${line}"`);
    }
    default:
      throw new Error(`Batch lines support add, set, nudge, rm, face, mask, group and html; got "${line}"`);
  }
}

async function runBatch(ops) {
  const body = { ops };
  if (opts.measure) body.calibrate = { ...calibOptions(), apply: false };
  const r = await api('POST', '/api/batch', body);
  out(`Applied ${r.applied} operations as one change (pm undo reverts all of them).`);
  if (r.calibration) printCalibration(r.calibration);
}

/** Size of the image pixel coordinates were read off: --image-width W [--image-height H], or
 *  --image-width <file.png|jpg> (read from the file). Nothing given = the full webcam frame. */
function imageSize() {
  const v = opts['image-width'];
  if (v === undefined || v === true) return {};
  if (/^\d+(\.\d+)?$/.test(String(v))) return { imageWidth: +v, ...(opts['image-height'] ? { imageHeight: +opts['image-height'] } : {}) };
  if (!fs.existsSync(v)) throw new Error(`--image-width: "${v}" is neither a number nor an image file`);
  const sz = readImageSize(fs.readFileSync(v));
  if (!sz) throw new Error(`--image-width: could not read the size of "${v}" (PNG or JPEG expected)`);
  return { imageWidth: sz.width, imageHeight: sz.height };
}

function readImageSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

function dotOptions() {
  const d = {};
  for (const k of ['cols', 'rows', 'size', 'margin']) if (opts[k] !== undefined) d[k] = +opts[k];
  for (const k of ['color', 'background']) if (opts[k] !== undefined) d[k] = opts[k];
  return d;
}

function calibOptions() {
  const body = {};
  const dots = dotOptions();
  if (Object.keys(dots).length) body.dots = dots;
  if (opts.settle) body.settleMs = +opts.settle;
  if (opts.average) body.average = +opts.average;
  if (opts.fix) body.fix = String(opts.fix).split(',');
  if (opts['fov-range']) body.fovRange = String(opts['fov-range']).split(',').map(Number);
  if (opts['no-floor']) body.floor = false;
  if (opts.cameras) body.cameras = String(opts.cameras).split(',');
  if (opts['no-snap']) body.snap = false;
  else if (opts.snap) body.snap = opts.snap === true ? true : +opts.snap;
  if (opts.focus) body.focus = opts.focus === true ? true : String(opts.focus).split(',');
  if (opts['no-boost']) body.boost = false;
  if (opts['boost-gain']) body.boostGain = +opts['boost-gain'];
  return body;
}

async function calibRun(body) {
  let r;
  try {
    r = await api('POST', '/api/calibration/run', body);
  } catch (err) {
    if (opts.debug) await saveDebug().catch(() => {});
    throw err;
  }
  if (opts.debug) r.debugImage = await saveDebug((r.cameras || []).map((c) => c.id));
  return r;
}

async function saveDebug(cameras = ['main']) {
  const files = [];
  for (const c of cameras) {
    const base = typeof opts.debug === 'string' ? opts.debug.replace(/\.png$/i, '') : path.join('captures', `calibration-${stamp()}`);
    const file = cameras.length > 1 || c !== 'main' ? `${base}-${c}.png` : `${base}.png`;
    files.push(await saveImage('/api/calibration/debug', file, 'png', `?camera=${encodeURIComponent(c)}`));
  }
  return files.join(', ');
}

function printCalibration(r) {
  if (opts.json) return out(r);
  if (!r.ok) return out(`Calibration FAILED: ${r.error}`);
  const v = (o, d = 4) => `(${[o.x, o.y, o.z].filter((x) => x !== undefined).map((n) => +n.toFixed(d)).join(', ')})`;
  const sg = (o, d = 4) => `(${[o.x, o.y, o.z].filter((x) => x !== undefined).map((n) => (n >= 0 ? '+' : '') + +n.toFixed(d)).join(', ')})`;
  const p = r.projector;
  const c = r.change;
  const lines = [
    `Calibration ${r.quality.toUpperCase()} (${r.applied ? 'applied, pm undo reverts' : 'not applied'}) in ${r.seconds.total} s`,
    `  error      ${r.error.rms} px rms, median ${r.error.median}, max ${r.error.max} over ${r.error.inliers}/${r.error.matched} dots  (before: ${r.before.rms} px rms)`,
    `  projector  pos ${v(p.position)} rot ${v(p.rotation, 3)} fov ${p.fov}${r.fovRange ? ` (allowed ${r.fovRange.join('-')})` : ''} lensShift ${v(p.lensShift)}`,
    `  change     pos ${sg(c.position)} rot ${sg(c.rotation, 3)} fov ${c.fov >= 0 ? '+' : ''}${c.fov} lensShift ${sg(c.lensShift)}`,
    `  surfaces   ${Object.entries(r.perSurface).map(([k, s]) => `${k} ${s.inliers}/${s.dots} ${s.rmsPx ?? '-'}px (before ${s.beforeRmsPx ?? '-'})`).join(' | ')}`,
    ...(r.cameras || [{ id: 'main', ...r.camera, dots: r.dots }]).map((cam) => {
      const w = cam.landmarks.reduce((a, l) => (l.errorPx > (a?.errorPx ?? -1) ? l : a), null);
      return `  ${(cam.id === 'main' ? 'webcam' : cam.id).padEnd(10)} ${cam.error.rms} px rms over ${cam.landmarks.length} landmarks${w ? ` (worst ${w.point} ${w.errorPx} px)` : ''}, ${cam.dots.decoded} dots decoded, ${cam.dots.onModel} on the model`;
    }),
    `  dots       ${r.dots.projected} projected; all cameras: ${r.dots.detected} found, ${r.dots.decoded} decoded, ${r.dots.onModel} on the model${r.dots.boosted ? ` (${r.dots.boosted} from the dark-surface pass)` : ''}`,
    ...(r.focus ? [`  focus      ${r.focus.onShapes} dots on ${r.focus.shapes === 'all' ? 'the shapes' : r.focus.shapes.join(', ')} (${r.focus.density}x denser), ${r.focus.elsewhere} elsewhere`] : []),
    ...(r.boost ? [`  boost      ${r.boost.dots} of ${r.boost.onShapes} dots on shapes shown again: ${Object.keys(r.boost.exposure).length ? `exposure x${Object.values(r.boost.exposure).join('/')}, ` : 'no exposure control, '}${r.boost.average} frames averaged`] : []),
    ...(r.cameras || []).filter((cam) => cam.snap && (cam.snap.kept.length || cam.snap.rejected.length)).map((cam) =>
      `  snap       ${cam.id}: kept ${cam.snap.kept.length} (rms ${cam.snap.rmsClicked} -> ${cam.snap.rms} px), rejected ${cam.snap.rejected.length}${cam.snap.rejected.length ? ` (${cam.snap.rejected.slice(0, 4).join(', ')}${cam.snap.rejected.length > 4 ? ', ...' : ''})` : ''}`),
    ...r.warnings.map((w) => `  ! ${w}`),
  ];
  if (r.debugImage) lines.push(`  debug      ${r.debugImage}`);
  out(lines.join('\n'));
}

const [cmd, ...rest] = pos;
const fn = commands[cmd || 'help'];
if (!fn) {
  console.error(`Unknown command "${cmd}". Run "pm help".`);
  process.exit(2);
}
Promise.resolve(fn(rest)).catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
