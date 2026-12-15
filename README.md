# Concepts notes viewer

Upload `.concepts` files (Android/Windows), one or many at once, and read them in the browser as sharp vector strokes.
iPad `.concept` files are rejected. Several people can open the same note, draw on it together and follow each
other's view.

Uploading a file again updates the note and keeps its link. A note is matched by the drawing's Concepts identifier
and the file name, because Concepts keeps the identifier when a drawing is duplicated. Uploaded files are converted
and stored, so keep your originals.

This project isn't affiliated with TopHatch, the maker of Concepts. The file format was worked out from real files.

## Run it

You need Docker with Compose.

    mkdir -p data
    docker compose up -d --build

The viewer listens on <http://127.0.0.1:8769/>, and notes go to `./data`. Compose reads `VIEWER_PORT` and
`VIEWER_DATA` from the environment or a `.env` file to change either.

There is no login. Anyone who can reach the port can read, edit, rename and delete every note. Publish it only
on a private network, or behind a reverse proxy that does the authentication. The maintainer's instance is reachable
only over a Tailscale tailnet.

The container runs as user 1000 with a read-only root filesystem, so the data folder must be writable by uid 1000.
If the folder doesn't exist, Docker creates it owned by root, and the server exits with a message saying so.

### Configuration

The server reads these environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | `/data` | Folder for notes, the archive and the library layout |
| `PORT` | `8000` | Port the server listens on, on all interfaces |
| `HOME_LINK` | unset | URL for a footer link on the notes list. Unset, there is no footer |
| `SHOW_PALETTE` | unset | `1` shows a link to `palette.png` on the notes list |
| `MAX_UPLOAD_BYTES` | 2 GiB | Largest accepted upload |
| `ALLOWED_HOSTS` | `*` | Comma-separated host names the server answers to |
| `SECRET_KEY` | random per start | Not used yet. Sessions or accounts will need a fixed one |

`compose.yaml` defaults `HOME_LINK` and `SHOW_PALETTE` to the maintainer's instance. That gives a footer link to the
maintainer's server and a link to their colour legend. To turn both off, put this in a `.env` file next to
`compose.yaml`:

    HOME_LINK=
    SHOW_PALETTE=0

### Data folder

Each note is a folder in `notes/` holding `notes.json`, `notes.bin`, the uploaded `source.concepts`, extracted
images, `edits.json` and the last 50 edit states in `history/`. A replaced drawing moves to `archive/` with its edits.
`library.json` holds folders and the order of the notes list. Back the whole folder up while the server is stopped.
The server writes each JSON file to a temporary file, syncs it to disk and renames it over the old one, so a crash
leaves either the old file or the new one.

Only one server process may use a data folder. Live drawing rooms and the locks that order saves are kept in the
server's memory, and the server holds `.server.lock` in the data folder to refuse a second process.

## Develop

The server is Python 3.13, managed with uv. The browser code is strict TypeScript in `app/static`, with a few React
components. `npm run build` writes the compiled `.js` and `.css` files beside the sources, and git ignores them.
`docs/frontend.md` covers the browser build and the git hooks. `docs/backend.md` covers the server.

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

## Maintainer's deployment

The maintainer's instance runs on a host called `server` from `~/Serving/concepts-viewer`, published on the tailnet
at <https://server.mole-tint.ts.net:8449/>. A second Compose project, `notes-viewer`, runs the same image.
`./deploy.sh` builds the revision on GitHub `main` there, copies both data folders aside and restarts both services.
The concepts-viewer data folder isn't in the host's backup config.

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

## License

There is no license yet, so the code isn't open source. Choosing one is still an open decision.
