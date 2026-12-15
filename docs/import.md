# Importing Concepts drawings

## How the file is read

`app/concepts.py` holds what was worked out from real files:

- A `.concepts` file is a ZIP. `tree.pack` is MessagePack and `resources/` holds pasted images.
- Stroke points are 16 bytes each: x and y as floats, then four uint16 of speed, pressure and two pen-angle values.
  The y axis points up. Pressure varies pen width gently (`PRESSURE_*`, 0.8–1.2× the stored width). Speed is ignored.
- Images sit centred on the translation of their transform.
- A placed PDF page is an image item whose resource is a `.pdf`: field 3 is the 0-based page number and field 4 the size.
  Each page is rendered at upload with pypdfium2, at 4 px per canvas unit (800–4096 px on the longest side), so it
  stays sharp when zoomed in. A note's pages share a 32-megapixel budget for phone GPUs. Line art is stored as PNG,
  photos and scans as JPEG, whichever is smaller.
- A stroke's stored width already includes any resizing. Don't scale it by the transform.
- Brush field 4 is the smoothness setting. At 0 the app curves through point midpoints, which the viewer copies.
  Higher settings are approximated by `smooth()`, fitted to the user's straight underlines.
- A stroke with no pen-dynamics value (`d[4]` is null) is a snapped line or shape: exact corners, no curving.
- Tool 6 is the dotted line. Dot spacing is a visual guess, `DOT_SPACING`.

Unknown item types are counted, not fatal; the viewer tells the reader how many it couldn't show.
Airbrush softness and brush textures aren't reproduced. See-through strokes and the highlighter brush (`HIGHLIGHTER`, stored opaque) draw as a flat wash under the writing; on dark paper the wash is darkened so light writing stays readable.

## Heading detection

- **Sections**: headings are found in the browser from underlines of the same colour and larger writing, so any file works. Highlights are ignored.
- **Profiles**: an optional `profile.json` in a note's folder tunes Sections by hand. `headingColors` lists the ink colour
  names headings use (default: the note's most used ink). `sections.hide` drops found headings whose centre is in a box, and
  `sections.add` turns the strokes in a box into a heading; boxes are canvas coordinates `[x0, y0, x1, y1]`. Profiles are kept
  across uploads. `window.__viewer.sections` lists the found headings with their positions.

## Replacing a drawing

Edits are stored in `edits.json` beside the note, as a transform per stroke or image plus hidden items, colour changes and
new ink. The note's data isn't rewritten and the Concepts file is never touched. Edits refer to stroke positions, so they
carry over only when an upload has the same drawing data; a changed file clears them.

When two people edit a drawing, each save includes the revision it started from. The server combines their
changes in `merge_edits` in `app/edits.py`. If both people move or recolour the same item, the later save wins.
The viewer applies incoming changes in place when possible. The server rejects saves for a drawing that has
since been replaced.

Each imported note keeps the uploaded file as `source.concepts`. Bump `FORMAT` in `concepts.py` and stored notes rebuild on start.
