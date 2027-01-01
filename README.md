# <img src="app/static/favicon.svg" width="40" height="40" alt=""> Penrelay

**Follow the pen.**

Penrelay is a self-hosted Concepts viewer and collaborative whiteboard.
Open [Concepts](https://concepts.app/) drawings in a browser, write on them with a stylus and share a live canvas.
You can also start with a blank page or annotate a PDF.

![A unit circle drawn in the viewer, with colour-coded sine and cosine and a minimap](docs/screenshots/viewer.png)

## What you can do

- Send a link to the part of a drawing you want to discuss. Others can follow your view or explore on their own.
- Hide individual ink colours, jump between headings or replay the drawing stroke by stroke.
- Draw together with pens and highlighters. Move, resize and recolour strokes, or erase just part of a line.
- Reopen a saved drawing offline and keep writing. [Edits sync when you reconnect](docs/offline.md).

![The drawing library with six illustrated maths notes, search and upload controls](docs/screenshots/library.png)

## Run locally

Install Docker with Compose and save this as `compose.yaml`. You don't need to clone the repository.

```yaml
name: penrelay
services:
  penrelay:
    image: ghcr.io/jinrehacek/penrelay:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:8769:8000"
    volumes:
      - data:/data
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 2g
volumes:
  data:
```

Run `docker compose up -d` in the same folder. Open <http://127.0.0.1:8769/> and choose **Blank canvas**
or drop a `.concepts` file into the library. Drawings live in the `penrelay_data` volume.
To update, run `docker compose pull`, then `docker compose up -d`.

**There is no login.** Anyone who can reach the viewer can read, change or delete every drawing.
Keep it private or require authentication at a reverse proxy. See [self-hosting and backups](docs/self-hosting.md)
and [security](SECURITY.md) before sharing access.

## File support

Import `.concepts` drawings from Android and Windows. The iPad `.concept` format is unsupported.
Brush textures and airbrush effects can look different. Keep your originals. The viewer stores
edits separately and leaves the uploaded file untouched.

Uploading the same drawing under the same filename keeps its link. If the drawing data changed,
the viewer archives the previous version with its edits. See [how imports work](docs/import.md).

Penrelay is an independent project with no affiliation to TopHatch, the maker of Concepts.

## Develop

Use Python 3.13, uv and Node.js 24. Run `uv sync` and `npm ci`, then start `npm run watch` in one
terminal and `DATA_DIR=data uv run python app/server.py` in another. Open <http://localhost:8000/>.
Use a separate data directory if the Docker instance is running.

The [design guide](docs/design.md) covers the logo, colours and library controls.
See the [frontend](docs/frontend.md) and [backend](docs/backend.md) guides for the build and server architecture.
Run the checks relevant to your change. Before the first browser test, run `uv run playwright install chromium`.

    uv run ruff format --check . && uv run ruff check .
    npm run check                          # Biome, then tsc
    PYTHONPATH=app uv run python -m unittest discover -s tests
    node --test tests/queue.mjs tests/ink.mjs tests/outbox.mjs
    npm run build && PYTHONPATH=app uv run python tests/browser.py
    PYTHONPATH=app uv run python tests/browser_canvases.py
    PYTHONPATH=app uv run python tests/offline.py

See [Contributing](CONTRIBUTING.md) for bug reports and pull requests. [Report vulnerabilities privately](SECURITY.md).

## License

Penrelay is licensed under the [GNU General Public License, version 3 only](LICENSE).
The stroke smoothing code adapts [perfect-freehand](https://github.com/steveruizok/perfect-freehand).
Its [MIT notice](app/static/viewer/ink.ts) also ships in the compiled JavaScript. The library's buttons, menus, tooltips
and alert dialog adapt [shadcn/ui](https://ui.shadcn.com), under its [MIT license](app/static/ui/shadcn/LICENSE.md).
