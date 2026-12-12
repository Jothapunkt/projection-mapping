# HTTP API

Base URL `http://127.0.0.1:7777` (change with `--port` / `--host`). JSON in, JSON out. If the app was
started with `--token`, send `Authorization: Bearer <token>` or `?token=<token>`.
`GET /api` lists every endpoint. Errors come back as `{ "error": "..." }` with a 4xx/5xx status.

## Scene

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/state` | | whole scene |
| PUT | `/api/state` | whole scene | replaces it |
| PATCH | `/api/state` | partial scene (deep merge; `shapes` array replaces) | scene |
| POST | `/api/undo`, `/api/redo` | | `{ ok, state }` |
| GET | `/api/shapes` | | shapes |
| POST | `/api/shapes` | shape (`type` = `cuboid` or `cylinder`; other fields optional) | new shape |
| GET / PATCH / DELETE | `/api/shapes/:id` | PATCH: partial shape, deep merged | shape |
| POST | `/api/shapes/:id/faces` | `{ "faces": "all" \| ["front","top"], "content": {face} }` | shape |
| GET / PATCH | `/api/projector` | partial projector | projector |
| POST | `/api/projector/look-at` | `{ x, y, z }` | projector (rotation updated, roll kept) |
| GET / PATCH | `/api/settings` | `{ testPattern, showEdges, blackout, background }` | settings |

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
        "top": { "kind": "color", "color": "#00ff00" },
        "back": { "kind": "off" }
      }
    },
    { "id": "cyl1", "type": "cylinder", "radius": 0.12, "height": 0.4, "segments": 64, "faces": { "side": {}, "top": {}, "bottom": {} } }
  ]
}
```

Units: meters and degrees; Y up; rotation order YXZ. Projector `fov` is vertical; `lensShift` is a
fraction of the image size. Face `kind`: `color`, `media` (falls back to `color` while loading or if
missing) or `off` (black). `fit`: `stretch`, `cover` (crop) or `contain` (letterbox).
`brightness` 0–1 scales the face. `rotation` rotates the image on the face.

## Media

| Method | Path | |
|---|---|---|
| GET | `/api/media` | list `[{ name, type, bytes }]` |
| POST | `/api/media?name=cat.gif` | raw file bytes as body (add `&overwrite=1` to replace) |
| POST | `/api/media` | JSON `{ "path": "/abs/file.gif" }` (file on the app's machine) or `{ "name", "data": "<base64>" }` |
| DELETE | `/api/media/:name` | |
| GET | `/media/:name` | the file itself (no token needed) |

Supported: png, jpg, gif (animated), webp, bmp, svg, mp4, webm, mov. Faces refer to media by name.

## Feedback loop

| Method | Path | Query | Returns |
|---|---|---|---|
| GET | `/api/webcam` | `format=jpeg\|png`, `quality=1-100`, `maxWidth=N` | current webcam frame (JPEG by default) |
| GET | `/api/webcam/devices` | | `{ current, devices: [{ deviceId, label }] }` |
| POST | `/api/webcam` | `{ deviceId, width, height }` | switches camera, returns its settings |
| GET | `/api/screenshot` | `format=png\|jpeg`, `quality`, `maxWidth` | a freshly rendered frame of the output window (PNG by default) |

The webcam runs in the config window, so that window must stay open (it can be minimized).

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
