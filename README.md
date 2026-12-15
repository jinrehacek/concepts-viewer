# Concepts notes viewer

Upload `.concepts` files (Android/Windows), one or many at once, and read them in the browser as sharp vector strokes.
iPad `.concept` files are rejected.

Live, tailnet only: <https://server.mole-tint.ts.net:8449/>

Runs on `server` from `~/Serving/concepts-viewer`. Notes live in `data/` there, which isn't in the backup
config; uploaded files are converted, so keep your originals. Uploading a file again updates the note and keeps its link. A note is matched by the drawing's
Concepts identifier and the file name, because Concepts keeps the identifier when a drawing is duplicated.

## Develop

The server is Python, managed with uv. The browser code is strict TypeScript in `app/static`. esbuild compiles each
`.ts` file to a `.js` file beside it, and git ignores those.

    uv sync && npm ci
    npm run watch                          # recompiles on save
    DATA_DIR=data uv run python app/server.py   # http://localhost:8000

Before pushing, run what CI runs:

    uv run ruff format --check . && uv run ruff check .
    npm run check                          # Biome, then tsc
    PYTHONPATH=app uv run python -m unittest discover -s tests
    node --test tests/queue.mjs tests/ink.mjs tests/outbox.mjs
    npm run build && PYTHONPATH=app uv run python tests/browser.py
    PYTHONPATH=app uv run python tests/offline.py

Biome doesn't sort imports. Module order matters here, because the viewer's modules set up the page as they load.

## Deploy

    rsync -a --delete --exclude data --exclude __pycache__ --exclude node_modules --exclude .venv ./ server:Serving/concepts-viewer/
    ssh server 'cd ~/Serving/concepts-viewer && docker compose up -d --build'

Tailscale Serve was set once, and persists:

    tailscale serve --bg --https=8449 http://127.0.0.1:8769

## How the file is read

`app/concepts.py` holds what was worked out from real files:

- A `.concepts` file is a ZIP. `tree.pack` is MessagePack and `resources/` holds pasted images.
- Stroke points are 16 bytes each: x and y as floats, then four uint16 of speed, pressure and two pen-angle values.
  The y axis points up. Pressure varies pen width gently (`PRESSURE_*`, 0.8–1.2× the stored width). Speed is ignored.
- Images sit centred on the translation of their transform.
- A placed PDF page is an image item whose resource is a `.pdf`: field 3 is the 0-based page number and field 4 the size.
  Each page is rendered to a JPEG at upload with pypdfium2, sized to how large it sits on the canvas (800–2048 px).
- A stroke's stored width already includes any resizing. Don't scale it by the transform.
- Brush field 4 is the smoothness setting. At 0 the app curves through point midpoints, which the viewer copies.
  Higher settings are approximated by `smooth()`, fitted to the user's straight underlines.
- A stroke with no pen-dynamics value (`d[4]` is null) is a snapped line or shape: exact corners, no curving.
- Tool 6 is the dotted line. Dot spacing is a visual guess, `DOT_SPACING`.

Unknown item types are counted, not fatal; the viewer tells the reader how many it couldn't show.
Airbrush softness and brush textures aren't reproduced. See-through strokes and the highlighter brush (`HIGHLIGHTER`, stored opaque) draw as a flat wash under the writing; on dark paper the wash is darkened so light writing stays readable.

## Viewer features

- **Sections**: headings are found in the browser from underlines of the same colour and larger writing, so any file works. Highlights are ignored.
- **Profiles**: an optional `profile.json` in a note's folder tunes Sections by hand. `headingColors` lists the ink colour
  names headings use (default: the note's most used ink). `sections.hide` drops found headings whose centre is in a box, and
  `sections.add` turns the strokes in a box into a heading; boxes are canvas coordinates `[x0, y0, x1, y1]`. Profiles are kept
  across uploads. `window.__viewer.sections` lists the found headings with their positions.
- **Rename** from the notes list. The name survives uploading the file again.
- **Folders and order**: drag a note or folder by its grip to reorder, or drop a note on a folder's name to file it.
  The layout lives in `data/library.json`; new uploads appear at the top.
- **Focus**: show, hide or solo each ink colour and the pasted images. Colours with the same name merge; highlights stay separate from pen ink.
- **Time machine**: replays strokes by timestamp, with the camera following the pen.
- **Edit**: pen, marker, select, move, resize, rotate, recolour, duplicate, delete, undo and redo.
- **Writing tools** save widths and colours per tool on this device. Choose a Copic swatch, use the HSL triangle
  or enter a marker code or hex colour. Screen colours approximate [Copic's ink samples](https://copic.jp/en/color/sketch/).
- **Leash** steadies line work. At 0% it is off. At 100% the pen and marker draw a straight line between touch
  and release. Under Pen settings, the handwriting filter controls how closely ink follows each movement.
  The default is 30%. The old Smooth toggle used 72% when enabled.
- **Layers and erasing** let you move selected strokes to another layer or erase part of a stroke. On pens that
  report the barrel button, hold it to erase and release it to resume writing.
- **Minimap, dark paper, full screen, picture export, links to a view, keyboard shortcuts** (press `?`).

Edits are stored in `edits.json` beside the note, as a transform per stroke or image plus hidden items, colour changes and
new ink. The note's data isn't rewritten and the Concepts file is never touched. Edits refer to stroke positions, so they
carry over only when an upload has the same drawing data; a changed file clears them.

Each note keeps the uploaded file as `source.concepts`. Bump `FORMAT` in `concepts.py` and stored notes rebuild on start.
