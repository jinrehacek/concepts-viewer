# Frontend

The browser code lives in `app/static`. It has two parts, and each builds differently.

- **The canvas viewer** is `viewer/*.ts`, with `bridge.ts`. esbuild compiles each file to a `.js` file beside it, and the browser loads the files as separate ES modules. Nothing gets bundled. Module order is load order: `boot.ts` fetches the note and creates the WebGL context at the top level, and the modules after it set up the page as they load. `tests/browser.py` imports `/static/viewer/document.js` and `geometry.js` in the page to read live state, which only works because these files stay unbundled.
- **The React UI** has three entry points. The library loads `home.js` from `home.tsx` and the archive loads `archive.js` from `archive.tsx`. React renders both pages whole. The drawing page loads `viewer-ui.js` from `viewer-ui.tsx`. esbuild bundles each entry with React, Radix, Lucide and the components it uses from `ui/`. All three pages load `viewer-ui.css`, which Tailwind builds from `ui/tailwind.css`.

git ignores every build output.

## Commands

    npm ci                  # React, Radix, Lucide, Tailwind, esbuild, TypeScript, Biome
    npm run build           # modules, then bundle, then css
    npm run watch           # all three steps rebuild on save; reload the page
    npm run check           # Biome lint and format check, then strict tsc
    node --test tests/queue.mjs tests/ink.mjs tests/outbox.mjs
    npm run build && PYTHONPATH=app uv run python tests/browser.py
    PYTHONPATH=app uv run python tests/offline.py

`npm run modules`, `npm run bundle` and `npm run css` run each build step on its own.

To format and lint staged files before each commit, install the hooks once per clone:

    uvx lefthook@2.3.1 install

The hooks run `ruff format`, `ruff check --fix` and `biome check --write` on staged files, then stage the fixes again. `lefthook run pre-commit` installs them too. Hooks live in the shared `.git/hooks`, so installing them from one worktree installs them for every checkout of the repository.

## Rules for React code

**React never imports the viewer.** A bundle that imports `viewer/*` gets its own copy of those modules. `boot.ts` would then fetch the note a second time and open a second WebGL context. The two sides meet only in `bridge.ts`, through window events and DOM attributes. The viewer loads `bridge.ts` as a module and the bundle gets an inlined copy, so it may hold names and stateless helpers, never state.

**The viewer never imports React.** Canvas rendering and pointer handling stay plain TypeScript. To open React UI, a viewer module dispatches an event from `bridge.ts`. `openShortcuts()` is the example.

**Modals mark themselves.** A React dialog sets the `data-ui-modal` attribute (`MODAL` in `bridge.ts`). While one is open, the viewer's keyboard handler ignores keys. Radix closes a dialog on Esc in a capture listener and calls `preventDefault()`, and the viewer skips events that were already handled, so Esc closes the dialog and leaves the note open.

**The library and archive use shadcn/ui.** `ui/shadcn/` holds our copies of its button, tooltip, dropdown menu, context menu and alert dialog, restyled to match the library. Use these instead of a bare `<button>`, a `title` attribute or `confirm()`. `npx shadcn@latest add <name>` copies in another component. Restyle it, because its default sizes and colours don't match ours. `ui/tailwind.css` maps shadcn's colour names to the variables in `home.css`. `home.css` sits in the base layer, so Tailwind utilities win over it. Don't use these components on the drawing page yet, because viewer.css overrides them.

**viewer.css still wins on the drawing page.** Tailwind runs without preflight, so the old stylesheet still styles the page. Its rules aren't in a cascade layer, so they beat Tailwind's utilities. That includes element rules such as `button { all: unset }`, which also apply to React markup. Reuse the old classes where they fit: the shortcuts dialog's Close button is `className="text"`. viewer.css also sets the root font to 14px, which shrinks every rem-based Tailwind size. Give exact sizes in px, such as `gap-y-[6px]`. Take colours from the viewer's variables, such as `bg-(--surface)`, and dark paper works without extra code.

**Sort imports only in React files.** Biome's import sorting covers `*.tsx` only. Sorting the viewer's imports would change its load order.

## Static files

The service worker, `sw.ts`, is the exception: the server serves it as `/sw.js`, so it controls every page. It runs as a classic worker script, so it imports nothing, and `tsconfig.sw.json` type-checks it against the worker's globals instead of the DOM. See [offline.md](offline.md).

The server serves `/static/<name>.js|css` and `/static/viewer/<name>.js`. A name may contain only lowercase letters and hyphens. The build therefore emits no hashed chunks and no source maps. A new entry point needs a name in that form, or a wider route on the server.

The Docker image builds the frontend in its `web` stage, with `npm ci --ignore-scripts` and `npm run build`, and copies `app/static` into the runtime image. Node isn't in the runtime image.

## CI

`.github/workflows/test.yml` has these jobs:

- `changes` skips the code jobs when a pull request touches only Markdown and `docs/`.
- `lint` runs ruff.
- `web` runs Biome, tsc, the build and `npm audit --audit-level=high`.
- `suites` runs four jobs in parallel. One runs Python and Node tests, one runs the editor and canvas tests, and two split the offline scenarios. Pass `--shard 1` or `--shard 2` to `tests/offline.py` to reproduce either half locally.
- `test` requires all four jobs to pass on code changes.
- `workflows` runs actionlint and zizmor on the workflow files.
- `docker` builds the image, runs it read-only like `compose.yaml` and requests `/healthz`, `/` and each built static file.
