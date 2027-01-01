# TODO

Every change goes through a PR. Nothing lands on `main` directly. Wishes, opinions and the reasons behind them are in
`SUBJECTIVE_MEMORY.md` (not committed).

Every feature has to beat what already works: screen-sharing Concepts in Google Meet. Meet can't let students zoom on
their own or follow the teacher, can't take their annotations, and only shows video, not crisp vector ink.

Tags: **PR** means ready to build, **spike** is a throwaway experiment that settles a question, **blocked** waits on
something else, **idea** isn't planned yet.

## Now

- [ ] **PR: Laser pointer and fading ink.** Draw on the SVG overlay only. Never send it through `appendStroke`, the save
  queue or undo history, or it would be saved and merged. Model each laser movement as a short-lived event, so the
  WebSocket channel can carry it later unchanged.
- [ ] **Spike: Handwriting playground.** One page to write on with the Wacom and the S Pen, switching between the
  current algorithm, perfect-freehand with Excalidraw's settings (size 4.25×, thinning 0.6, smoothing 0.5,
  streamline 0.5, sine easing) and tuned variants. Pick by feel.
- [ ] **PR: Handwriting as good as Excalidraw.** Use the variant that won the playground.
  - Collect coalesced pointer events (`getCoalescedEvents`). Revisit the 1.5 px movement filter in `pointers.js`.
  - Record pressure on new ink. Excalidraw also has a separate constant-width mode for mice.
  - The live preview uses the same geometry as the finished stroke and extends as the pen moves. Today it rebuilds the
    whole preview on every event.
  - Check whether the zoomed-out simplification in `geometry.js` makes curves look like polygons.
  - Vendor perfect-freehand as one ESM file to keep the no-build-step rule. Check its license first.
  - Imported Concepts strokes keep rendering exactly as they do today.
- [ ] **Quality-of-life pass.** Collect the small annoyances from real lessons and fix them in batches.

## Next

- [ ] **Rename Concepts Viewer to Penrelay** and move the repository to `jinrehacek/penrelay`.
  Keep “Concepts viewer” and `.concepts` support prominent in the README and GitHub description.
  Add relevant GitHub topics so people looking for a viewer can find it.
  Consider **Talk & Chalk** as a name for live teaching mode.

- [ ] Create a blank infinite canvas. Offer plain, dotted, square and ruled backgrounds with adjustable spacing.
  Switching backgrounds must leave ink and imported content in place.
- [ ] Place selected PDF pages on the canvas with room to work between them. Let students point at a specific
  step, circle it briefly or bring in a photo of their work.
- [ ] **Spike: Excalidraw export.** A throwaway `.concepts` → `.excalidraw` converter. Strokes become freedraw
  elements with pressure, images and PDF pages become image elements, original brush data goes in `customData`. Open
  the 17,132-stroke test drawing on excalidraw.com and measure loading, panning and editing.
- [ ] **Decide: Build editor tools or borrow them.** Arrows (wanted, Excalidraw's are good), shapes, text and an eraser.
  If Excalidraw handles big drawings well, add an "Open in Excalidraw" button instead of rebuilding its tools. If it
  struggles, build arrows first in our viewer.
- [ ] **PR: Layers.** Keep imported ink apart from annotations, so re-importing a drawing updates the imported ink and
  keeps everyone's annotations. Today a changed upload archives the old version and its edits. Auto-sync would do that
  on every save Concepts makes and wipe the students' ink. Needed before auto-import.
- [ ] **PR: Personal annotation layers.** Each student writes over the teacher's drawing, toggles other people's ink
  and keeps their own copy of the lesson. Optional extra on top of layers.
- [ ] **PR: Live collaboration over WebSockets.** Ink appears while it's being drawn, before the pen lifts. Reuse the
  transport-free merge and save queue. WebRTC isn't needed while there's a central server.
- [ ] **PR: Presence.** Named, coloured cursors for everyone in the drawing.
- [ ] **PR: Teacher mode.** Students follow the teacher's camera, break away to explore, and jump back.

## Later

- [ ] **Auto-import from the tablet.** Tablet debugging is ready (subagent with `android-control` only). Probably Syncthing
  or FolderSync from the Android drawing folder to the server. Concepts says its Google Drive backup can't be used for
  syncing, and its interval is unknown. First measure when Concepts writes the drawing to disk: every stroke, every few
  seconds, or on leaving the canvas. Then detect changes, decode, find the new strokes and broadcast them. Needs layers.
- [ ] **Restore archived versions** from the archive page.
- [ ] **Export annotated notes to PDF.**
- [ ] **Textured brushes and airbrush softness.** The decoder keeps raw brush records and point data, so the
  information is already stored.
- [ ] **Brush compatibility work.** Make a reference drawing in Concepts with every brush at several widths,
  pressures, opacities and smoothing settings, plus Concepts' own export of it. Inventory brush IDs, compare our
  renders against the export automatically, and label each brush verified, approximate, fallback or unsupported.
  Pen speed and angle are stored but unused.
- [ ] **Research: `.concepts` writer** for round trips back into Concepts. This means reverse-engineering how
  Concepts writes its proprietary format, and Concepts may reject what we write. Low priority, since Concepts → viewer
  and Concepts → Excalidraw don't need it.
- [ ] **Excalidraw → viewer import**, so drawings made in Excalidraw open here too.
- [ ] **Converter CLI** (`concepts-convert lecture.concepts lecture.excalidraw`) and a public decoder API
  (`concepts.load(path)` with strokes, brushes and points).
- [ ] **Idea: Read-only notes CLI for handwritten infinite canvases.** Keep it separate from the converter.
  Render strokes, embedded images and saved Penrelay edits together so you can read the handwriting without OCR.
  - `notes list` shows notebook titles and modification dates.
  - `notes overview` shows the whole canvas. `notes crop x y w h` renders a region at full resolution.
  - `notes headings` finds headings by the ink colours each notebook uses and splits the canvas into sections
    you can open by ID.
  - `notes recent` shows the sections you last wrote in. `notes changes --since yesterday` shows what changed.
- [ ] **Shared handwriting code with Penlift.** Its input path already collects coalesced events. Its rendering is
  choppy too and gets reworked along the same lines.
- [ ] **Idea: Handwriting search with OCR.**
- [ ] Install the viewer as a PWA. Open saved drawings, create blank ones and edit offline. Test reconnecting
  after a lesson without losing local strokes or overwriting another person's work.
- [ ] **Spike: Local import without an account or upload.** Try decoding a standalone `.concepts` drawing in
  a Web Worker, then one with an embedded PDF. Compare TypeScript and WebAssembly for load time, peak memory
  and fidelity on the Galaxy Tab. Verify that import works offline after setup.
- [ ] **Idea: Contribute the converter to Excalidraw upstream** once it works reliably.

## Before going public

Not now. The repo stays private until the owner decides otherwise.

- [ ] Research whether anything comparable already exists.
- [ ] License, contributor docs, file-format spec and brush compatibility table.
- [ ] Example drawings and a clean-install test that doesn't need the owner's server.
- [ ] Remove the private hostname from the default `compose.yaml`. Document deploy, backup, restore and upgrades.
- [ ] Run both instances from the published `ghcr.io/jinrehacek/penrelay` image instead of building on the server.

## Low priority, from the first audit

- [ ] Verify that a backup of both data directories actually restores.
- [ ] Upload limits. The containers have 2 GiB of memory, but the decoder allows archive members up to 4 GiB
  (`MAX_MEMBER` in `concepts.py`).
- [ ] Read-only mode for viewers. Not wanted for now, since students should keep write access.

## Done

- [x] Split `viewer.html` into native ES modules. Separated decoding, export, storage, HTTP and edit merging.
- [x] Merge concurrent edits by stroke ID. Repeated saves no longer duplicate ink.
- [x] Replacing a note no longer loses the original if installing the new one fails.
- [x] Archive page for replaced drawings, with their edits.
- [x] Keep raw brush records, pen dynamics and point data in the decoder.
- [x] Regression tests and GitHub Actions CI.
- [x] Palette is optional (`SHOW_PALETTE`), on for the tailnet instance only.
- [x] Both instances deployed from `main` on the same commit.
