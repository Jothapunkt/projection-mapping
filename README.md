# Projection Mapping

![Config window (left) and projector output with the test pattern (right)](docs/screenshot.png)

Projection mapping onto 3D objects (cuboids with sharp or rounded edges, cylinders and cones, spheres,
wedges, turned profiles like vases and bowls, extruded outlines, flat panels and imported 3D models,
optionally in groups), with a projector output window,
a configuration window, a webcam for a feedback loop, and an HTTP API + CLI so the mapping can be
adjusted live by a script or by Claude.

## How it works

You model the real objects in front of the projector (position, rotation, size) and the projector
itself (position, rotation, field of view, lens shift). The app renders the scene from the
projector's point of view, fullscreen on the projector, so each face lands on the matching real
surface. Every face can show a flat color, an image, an animated GIF or a video, or be turned off.

- **Output window**: opens fullscreen on the second monitor (the projector). If only one monitor
  is connected it opens as a normal window.
- **Config window**: opens on the main monitor. Shapes list, shape and face editor, projector and
  output settings, media library, webcam picker, and a preview with three views: free 3D view,
  "through projector" (what the output shows), and the live webcam image.
- **Moving the projector by hand**: in the Projector panel, "Drag to move" / "Drag to turn" put
  arrows / rings on the projector in the 3D view (W / E switch between them), and the nudge buttons
  move it by a chosen step (left/right, up/down, closer/farther along its view, tilt, pan, roll). One
  drag or click is one undo step.
- **Webcam positions**: once a calibration has estimated where a webcam is (main webcam and extra
  cameras), the 3D view shows it as a green frustum labelled "(estimated)".
- **Hotkeys** (work in both windows): **F1 / F2 / F3** move the output to monitor 1 / 2 / 3 and
  make it fullscreen, **F11** toggles fullscreen. Monitors are numbered left to right; the number is
  shown on the projector when you switch, and in the Display dropdown.
- **API + CLI**: everything in the config window is also available over HTTP on
  `http://127.0.0.1:7777`, plus a webcam snapshot and a screenshot of the output. See
  [docs/API.md](docs/API.md).

## Mapping modes

The **Mapping mode** dropdown at the top of the config window says how a scene gets mapped; it is
saved with the workspace, and agents read it (`pm mode`) before a run and follow that mode's recipe in
[AGENTS.md](AGENTS.md):

| Mode | |
|---|---|
| Max effort | Full 3D model of every object, calibrated and measured to millimeters. Most accurate, slow. |
| Fast agent | The same tools with simple shapes and a fixed time / round budget (set next to the dropdown); then the agent hands over what is left. |
| Anchor face | Drag four corners on the projector onto one real flat face and type in its measured size (`pm anchor`): the projector pose comes out exactly, with true scale. A second face (side or top) also fixes the zoom. The rest is mapped relative to it. |
| Automap | One scan, and the app computes the webcam and projector poses, the floor, walls and a fitted box or cylinder per object (`pm automap`); the agent only names and approves. A few minutes, simple shapes. |
| Simple 2D | The agent picks the faces that suit projection and draws a plane, curved plane or polygon on each straight on the projector image (2D surfaces panel, `pm surfaces plane / curve / poly`); everything else stays black. No 3D model, no pose; minutes. |
| Projector space | One scan, then each surface becomes a pixel-exact outline in projector pixels with its own content (2D surfaces panel, `pm surfaces`). No 3D model, about a minute. |
| Manual | Drag the corners (corner pin) or a grid of the image directly on the projector, or reshape single shapes by dragging their corners (see Reshape below). |

**Touch-up** (Output panel, "Touch-up (warp)", or `pm warp edit on`) works on top of every mode: the
image's control points appear on the projector; drag them with the mouse, or click one and use the
arrow keys (Shift = 10 px, Alt = 0.2 px, Tab = next point, R = reset, Esc = done).

**Reshape** (Selected shape, "Reshape (drag corners)", or `pm reshape <id> edit on`) also works on
top of every mode: yellow dots on the corners of the shape's bounding box appear in the 3D view, the
"Through projector" view and on the projector; drag them and the faces follow. A dot keeps its
distance from the view's camera, so on the projector it lands exactly under the mouse; arrows nudge it
(Shift = 10 px, Alt = 0.2 px), PageUp / PageDown move it away from / toward the camera, Tab = next,
R = reset that corner, Esc = done. All windows follow live and the reshape is saved with the workspace.

Every mode benefits from a one-time **webcam lens calibration** with a printed checkerboard
(`pm lens capture`, `pm lens solve`; see AGENTS.md, "Lens calibration"): afterwards the app works on
undistorted frames and knows the camera's field of view exactly.

## Run it

Needs [Node.js](https://nodejs.org) 22.12 or newer (24 LTS recommended; on Windows, [nvm-windows](https://github.com/coreybutler/nvm-windows) makes switching easy). Works on Windows, macOS and Linux.

```sh
git clone https://github.com/Jothapunkt/projection-mapping.git
cd projection-mapping
npm install
npm start
```

On macOS, allow camera access for Electron/Terminal when asked. On Windows, if the firewall asks,
the API only listens on localhost, so you can decline network access. Allow it on private networks
if you want to [collaborate](#collaboration) with another PC: hosting needs inbound TCP 7779 and
UDP 7780.

### Options

Pass after `npm start --` (or set the matching `PM_*` environment variable):

| Option | Default | |
|---|---|---|
| `--port 7777` | 7777 | API port (`PM_PORT`) |
| `--host 127.0.0.1` | localhost only | Use `0.0.0.0` to reach the API from another machine; then also set `--token` |
| `--token SECRET` | none | Require `Authorization: Bearer SECRET` (or `?token=`) on API calls |
| `--display N` | first non-main monitor | Which monitor gets the output window: a number 1, 2, 3 ... (left to right) or an id from `pm displays` |
| `--windowed` | off | Don't go fullscreen on start |
| `--data DIR` | app data folder | Where `project.json` and `media/` live |
| `--project FILE` | `DIR/project.json` | Scene file (autosaved on every change) |
| `--fake-webcam` | off | Use Chromium's synthetic test video instead of a camera |
| `--phone-port 7778` | 7778 | HTTPS port for the phone camera page (`PM_PHONE_PORT`); `0` turns it off |
| `--phone-host IP` | auto | Address put in the phone URL / QR code, if the automatic choice (first LAN IPv4) is wrong |
| `--collab-port 7779` | 7779 | Port other PCs connect to while this one hosts a [collaboration](#collaboration) session (`PM_COLLAB_PORT`) |
| `--collab-name NAME` | computer name | Name shown to others in the session and in their "Join" list |
| `--collab-host [CODE]` | off | Host a session right after starting (with that code, or a random one) |
| `--discovery-port 7780` | 7780 | UDP port hosts announce themselves on |
| `--sim-camera` | off | Simulated webcam that sees the modeled scene lit by a hidden "true" projector, for testing calibration |

Example: `npm start -- --display 2 --port 8000`

## Workspaces

The app autosaves its live state, so a restart picks up where you left off. To keep several setups,
use **File** in the config window (or the buttons at the top left):

| Command | Shortcut |
|---|---|
| New workspace (no shapes, projector and calibration kept) | Ctrl+N |
| Open workspace… | Ctrl+O |
| Open recent (last 10, also in the dropdown) | Ctrl+Shift+1 … 9 |
| Save | Ctrl+S |
| Save as… | Ctrl+Shift+S |

A workspace (`.pmws`) contains the shapes, projector settings, calibration (landmarks, webcam pose,
projector model) and output settings, plus references to the media files, stored relative to the
workspace file, and the reference photos (always copied to `<name>-photos/` next to it). The window
title shows the workspace name and `•` for unsaved changes; opening another workspace asks first.
From the CLI: `pm save show.pmws`, `pm open show.pmws`, `pm recent`,
`pm open 1` (most recent). `pm save --copy-media` puts the media next to the file, for moving a show to
another PC. Details in [docs/API.md](docs/API.md#workspaces).

## Collaboration

Two people can edit the same mapping at once from two PCs on the same network. Both PCs run this app:

1. On the PC with the projector (the **host**), open **Collaborate → Host session**. It shows a
   six-digit code and the PC's addresses.
2. On the other PC (the **guest**), open **Collaborate → Join…**. Hosts on the network appear in the
   list; pick one, or type its address. Then type the code.

The guest's config window then edits the host's scene; the host's projector shows every change live,
drags included. Media the guest adds is uploaded to the host's library. The guest's Webcam view shows
the host's webcam, and calibrations and scans run on the host. The guest's own scene and output
window stay as they were and come back after **Leave**. Opening, creating and "Save as…" of workspaces
stay with the host, but **Save** works from either PC.

- **Who is where:** each person has a color. Shapes someone else has selected get a box in their color
  in the 3D view and a dot in the shapes list.
- **Undo is per person:** while collaborating, Ctrl+Z takes back your own last change. If someone
  changed the same thing after you, it says so ("Anna changed box1.position.x after you") and leaves
  it. Changes to different things never get in each other's way. For the same value, the last change
  wins.
- **Removing people:** the host's people list has a × next to each guest. **Stop hosting**
  disconnects everyone.

From the CLI: `pm collab host`, `pm collab hosts`, `pm collab join 192.168.1.20 --code 123456`,
`pm collab leave`, `pm collab kick <name>`. Protocol details in
[docs/API.md](docs/API.md#collaboration).

## Units and coordinates

- Meters and degrees. Y is up, the floor is y = 0, +Z points from the objects toward the viewer.
- Shape `position` is the center of the shape (lathe, extrusion and mesh shapes: their own origin,
  see below). Rotation is applied yaw (Y), then pitch (X), then roll (Z).
- Shapes in a group are positioned relative to the group, so moving the group moves all of them.

### Shapes

| Type | Geometry | Faces |
|---|---|---|
| `cuboid` | `size` {x,y,z}; `bevel` = radius of rounded edges and corners (0 = sharp) | `front` (+Z), `back`, `left` (−X), `right`, `top` (+Y), `bottom` |
| `cylinder` | `radius`, `height`; `radiusTop` makes a cone (0) or frustum (lamp shade, bucket) | `side`, `top`, `bottom` |
| `sphere` | `radius` | `surface` |
| `wedge` | `size`; full height at the back (−Z), sloping down to the front bottom edge (ramp, roof, lectern) | `slope`, `back`, `bottom`, `left`, `right` |
| `lathe` | `profile` [[radius, y], …] from bottom to top, turned around the Y axis (vase, bowl, bottle, lamp). Position = profile origin | `side`, `top`, `bottom` |
| `extrusion` | `outline` [[x, y], …] in the XY plane, extruded along Z by `depth` (sign, cut-out, frame, an irregular flat object) | `front` (+Z), `back`, `side` |
| `mesh` | `model` = an OBJ, STL, PLY or GLB file in the media folder; `scale` (number or {x,y,z}, e.g. 0.001 for mm), `anchor` = `origin`, `center` or `bottom` | `surface` |
| `panel` | `size.x`, `size.y`, flat, one-sided | `front` (+Z) |
| `polygon` | `outline` [[x, y], …] in the XY plane, flat (z = 0); any number of points, vertices draggable ("Drag vertices", `pm reshape <id> move v2 px= py=`) | `front` (+Z) |
| `curved` | `size.x`, `size.y` and `bend` {x, y, z}: where the middle of the plane moves (z bulges it toward the front, around the Y axis or `bendAxis: "x"`; x / y bow the edges). Column fronts, curved screens. The pink dot drags it | `front` (+Z) |

Any shape can carry `points`: named points in its own coordinates (`{ "handle": [0.05, 0.1, 0] }`),
which become extra landmarks `<id>:<name>` for the calibration. The image seam on round sides is at the
back. Images on `side` / `surface` faces wrap around (u = around, v = along the profile); imported
models use their own UVs or, without them, a projection from the front.

The calibration, the simulated camera and the projector output all use the same triangle meshes
(`src/shared/geometry.js`), so the measured geometry is exactly what is projected.

### Measuring real objects

After a calibration, `pm scan` and `pm reconstruct` triangulate what the webcam sees into 3D points
and report, per shape, how far the model is from the real object in millimeters. `pm fit <id>` adjusts
a shape to the points (`--profile 12` measures a vase's or bottle's profile), and `pm scanmesh <id>`
replaces a shape with a mesh of its measured surface. See AGENTS.md, step 5, and docs/API.md,
"Measuring shapes".

- Shapes in a group are positioned relative to the group, so moving the group moves all of them.
- Projector: `fov` is the **vertical** field of view. `lensShift` moves the image by a fraction of
  its size (`lensShift.y = 0.5` = image moved up by half its height), like the lens shift / offset
  in a projector's spec sheet. Most projectors project upwards from the lens axis, so a positive
  `lensShift.y` is typical for a table-mounted projector.

## Calibrating

### Automatic (recommended)

The app can measure the projector itself with the webcam:

1. Model your objects roughly (position, rotation, size) and point the webcam at them.
2. Once per webcam position, mark at least 6 corners of your shapes in the webcam image: in the config
   window under **Auto calibration**, pick a corner (e.g. `box1:top-front-left`) and click it in the
   Webcam view. Use corners of at least two faces. Clicks are snapped to the exact image corner.
3. Press **Calibrate**. The projector shows a sequence of coded dot grids for about 10 seconds, then the
   projector pose, field of view and lens shift are set. The result shows the remaining error in
   projector pixels and warns about shapes that don't match.

### Phone as a camera (WebRTC, live)

The app serves a page for your phone on the local network, so no camera app is needed. The phone sends
its camera to the app peer to peer over WebRTC: hardware H.264, up to 1080p60, with about 100 ms
latency. That is much smoother than DroidCam-style apps or MJPEG.

1. Phone and PC on the same Wi-Fi (or the PC on Ethernet in the same network). The first time, allow
   the app through the firewall (Windows asks; tick *Private networks*).
2. The config window's **Webcam** panel shows a QR code and the address
   `https://<pc-ip>:7778/cam/<key>` (also `pm phone`). Open it with the iPhone camera / Safari.
3. Safari warns about the certificate (it's self-signed, made by the app on first start): *Show
   Details → visit this website*. Then tap **Start** and allow the camera.
4. In the app pick **Phone `<name>` (WebRTC)** as the webcam (or **Main webcam** in the phone list), or
   add it under **Auto calibration → Cameras** as an extra camera (`pm webcam use phone:<name>`,
   `pm cameras add phone --device phone:<name>`).

**Several phones** can be connected at the same time, all through the same address. Each phone has a
name in the first field of its page (made up on first use, e.g. `iphone-k3f`, and remembered on the
phone; you can change it, or preset it with `?name=left` at the end of the URL). Each phone becomes
its own camera, `phone:<name>`. Every phone needs a different name: if a second phone uses a name that
is already connected, it is refused. Plain `phone` means the first connected phone. Click **Add another
phone** in the Webcam panel to show the QR code again. Two or more streams at 1080p60 can be too much
for the Wi-Fi; 1080p30 on each phone is plenty for calibration.

On the phone you can pick the lens (wide / ultra-wide / front), 720p / 1080p / 4K, 30 / 60 fps, and
whether to keep fps or sharpness when the encoder or network can't keep up. The page keeps the screen
awake and reconnects by itself (e.g. after an app restart). Keep the page in the foreground, because iOS
stops the camera in background tabs. Mount the phone in landscape and don't rotate it, since rotating
swaps the image size. The key in the URL and the certificate are stored in `<data>/phone-camera.json`.
Delete that file to make new ones.

**Reference photos for the agent.** The phone page has a **Photo** button (and **…** to pick a picture
from the phone's camera app or gallery). Take a picture of something the agent would otherwise ask you
to type in, e.g. a measuring tape held against the anchor face, choose what it shows (it defaults to
the anchor face you're dragging), add a note if you like and tap **Save to workspace**. Photos appear
in the config window under **Reference photos**, are saved with the workspace (copied to
`<name>-photos/` next to the `.pmws` file), and agents read them with `pm photos`.

**Stuck between "Connecting…" and "failed"?** Then the page loaded (HTTPS works), but the video
connection can't get through: it goes straight between phone and PC over UDP, with no server in between.
Click **Why?** next to the phone in the Webcam panel (or tap **Details** on the phone, or run `pm phone`):
it lists the addresses both sides offered, the checks between them and a likely cause. Common ones:
- Checks sent but never answered: UDP is blocked on the PC. On macOS allow **Local Network** access
  (System Settings → Privacy & Security → Local Network) for the app, or for Terminal / your editor if
  you started it from there, and check that the macOS firewall doesn't block "Electron Helper". On
  Windows, set the network to Private or allow Electron through the firewall.
- No common subnet: the phone is on a guest Wi-Fi, another SSID, a VPN or mobile data.

More cameras help a lot when one webcam sees the scene from a poor angle. Add a second webcam or your
phone (virtual webcam app like DroidCam/Iris, or an MJPEG/snapshot URL from an IP camera app) under
**Auto calibration → Cameras** or with `pm cameras add`, mark its landmarks the same way, and
**Calibrate** uses all cameras together.

Dot density, size and colors are configurable; **Show dots** projects the grid by hand. Lock the webcam's
exposure if your camera software allows it. From the command line: `pm calibrate`, `pm measure`
(measure without changing anything), `pm dots suggest` (pick a dot color), `pm overlay` (draw in the projector image), `pm scan` + `pm lookup` (webcam pixel → projector pixel), `pm solve` (pose from your own points), see `pm help`. Agents: see [AGENTS.md](AGENTS.md).

### By hand

1. Measure roughly where the projector is relative to your objects and enter it under Projector,
   or use "Aim at selected shape".
2. Turn on **Test pattern**: every face gets a distinct color, a grid, an outline, its name and an
   arrow pointing to the face's "up".
3. Adjust projector rotation, FOV and position until the outlines match the real edges. The webcam
   view helps when you can't see the objects from your desk.
4. Turn the test pattern off and assign colors or media to faces.

## HTML on faces

Faces can show live web pages: a URL, an HTML file or inline markup, animated and scripted, rendered
in hidden offscreen browser windows (one per source, shared by every face that shows it). Other
applications can push content into them through the API or CLI:

```sh
node bin/pm.js html set clock https://example.com/clock --on box1:front,top   # a URL on two faces
node bin/pm.js html set score scoreboard.html fps=10 --on cyl1:side           # a local HTML file
node bin/pm.js html set hi --markup "<h1 style='color:white'>Hello</h1>" transparent=true --on box1:right
node bin/pm.js html send score '{"home": 3, "away": 1}'     # page gets a "message" event
node bin/pm.js html content hi "<h1>Updated</h1>"           # replace the body live
node bin/pm.js html                                         # status, errors, console messages
```

A wide page can wrap around an object with face regions (`region=x,y,w,h`). Details: docs/API.md,
"HTML on faces". Pages are sandboxed and cannot call the app's API.

**Prebuilt widgets** are ready-made animated pages that size themselves to the face: clock, advent
candles (lit by date), falling snowflakes, Christmas countdown, fireplace, Christmas tree, fairy
lights (hanging arcs, a frame around the face, or a strip for long thin faces), icicles, greeting,
starfield, aquarium, lava lamp, scrolling text and fireworks. Pick "Prebuilt widget"
as a face's content in the config window, or:

```sh
node bin/pm.js widgets                                   # list them and their options
node bin/pm.js widget advent box1 front candles=purple   # show one on a face
node bin/pm.js widget clock cyl1 side style=digital date=true
```

Open `src/widgets/gallery.html` in a browser to preview them all at different face shapes.

## CLI

```sh
npm run cli -- help            # or: node bin/pm.js help
node bin/pm.js shapes
node bin/pm.js set box1 position.x=0.12 rotation.y=30
node bin/pm.js nudge projector rotation.x=-0.5
node bin/pm.js face cyl1 side media fire.gif fit=cover
node bin/pm.js face box1 all color #ff0000
node bin/pm.js pattern on
node bin/pm.js capture         # saves a webcam frame and an output screenshot into ./captures
node bin/pm.js save shows/shelf.pmws   # save the workspace; pm open / pm recent to load it again
```

`npm link` makes it available as `pm` everywhere.

## Project layout

```
src/main/main.js        Electron main process: windows, displays, IPC, services
src/main/state.js       Scene model, validation, undo/redo, autosave
src/main/media.js       Media library (images, GIFs, videos, 3D models, HTML files)
src/main/html.js        HTML sources: offscreen pages, frames to the windows, message/eval/input
src/widgets/            Prebuilt widgets: catalog.js (list, options, Advent dates), widget.html/.js
                        (runtime), one <id>.js per widget, gallery.html (preview)
src/shared/geometry.js  Shape meshes and OBJ/STL/PLY/GLB parsers, shared by main and renderer
src/main/workspace.js   Workspace files: save / open / recent list
src/main/photos.js      Reference photos (phone Photo button): library, links to shapes/faces
src/main/api.js         HTTP API
src/main/collab/        Collaboration: diff.js (scene diffs for per-person undo and updates), server.js
                        (host), client.js (guest), discovery.js (UDP announcements on the network)
src/main/calib/         Automatic calibration: dot patterns, detection, solver, simulated camera,
                        Gray-code scan, 3D reconstruction and shape fitting (reconstruct.js)
src/main/phone.js       Phone camera: HTTPS page + self-signed certificate + WebRTC signaling
src/main/calib/         Automatic calibration: dot patterns, detection, solver, simulated camera
src/preload.js          Bridge between windows and the main process
src/renderer/shared/scene.js   Builds the three.js scene, GIF decoding, projector camera
src/renderer/output/    Projector output window
src/renderer/config/    Configuration window
bin/pm.js               CLI
test/                   Unit tests (npm test)
```

## Roadmap ideas

- Corner-pin / mesh warp on top of the 3D mapping for fine correction.
- Per-face effects, and faces on imported models (material groups).
