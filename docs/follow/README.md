# Follow camera playground

A standalone page for trying the camera behaviours in `PRODUCT.md` before any of them reach the app.
A simulated presenter writes a worked example on a tablet: a quadratic, a check of both roots, the
factored form and Vieta's formulas, in four places on the board. Two followers watch. One is a
laptop sharing its screen into a call, the other a reader you can pan and zoom. You can change each
follower's screen shape, how the presenter shares, how followers get back to the presenter, and how
fast the camera may move. Nothing here touches the app's code or data.

## Run it

From the repository root, after `npm ci`:

```sh
npx esbuild docs/follow/src/main.ts --bundle --outfile=docs/follow/follow.js \
  --servedir=docs/follow --serve=127.0.0.1:8123 --watch
```

Open <http://127.0.0.1:8123/>. esbuild keeps `follow.js` in memory, so nothing new appears in the
working tree, and it rebuilds when a source file changes. Reload the page to see the change.

To get files you can open without a server:

```sh
out=$(mktemp -d)
cp docs/follow/index.html docs/follow/style.css "$out/"
npx esbuild docs/follow/src/main.ts --bundle --outfile="$out/follow.js"
echo "$out/index.html"
```

## What to try

- **Look around, then wait.** Drag the reader's view somewhere else. The status chip says
  "Looking around" and a live inset of the presenter's view appears in the corner. When the
  presenter writes something you can't see, the chip counts down and the view moves back.
- **Interrupt a return.** Touch, scroll or press an arrow key during the countdown or the glide.
  The camera stops in that frame and the wait starts again.
- **Return by hand.** Press the chip's Return button, tap the inset, or focus a follower and press
  <kbd>R</kbd>. Untick "Return by itself" to leave these as the only way back.
- **Freeze.** "Freeze shared view" pins what followers see while the presenter writes elsewhere.
  Followers who look away aren't pulled back while it is frozen. Unfreeze and they catch up.
- **Change the screen.** Switch a follower between a 16:9 call share, a 16:10 laptop, a phone in
  either orientation and a portrait tablet. "Actual size" draws it at its real CSS size, up to the
  page width, so you can judge how readable the writing is.
- **Change what is shared.** Compare framing the active calculation, the current line, mirroring
  the tablet's screen and chasing the pen. The presenter's tablet shows the shared region as a
  dashed box and each follower's view as an outline.
- **Change the motion.** Lower the pan speed, turn off zooming out on long moves, set "Room around
  the frame" to 0 to see a camera that re-frames on every stroke, or pick cuts instead of glides.
  The page starts with cuts if the system asks for reduced motion.

The "Numbers since restart" table counts automatic moves, how far and fast they went, how often the
newest stroke was fully on screen while the presenter wrote, and how tall a line of writing was on
the follower's screen.

## How it works

The presenter shares a region of the board, not a camera. Each follower fits that region to its
own screen. A portrait phone that mirrored the tablet's landscape camera would show the whole
tablet screen with writing 10 px tall. Fitting the calculation instead shows it at about 19 px.

A follower is in one of four states:

```
following ──input──▶ free ──new ink──▶ pending ──delay over──▶ returning ──arrived──▶ following
```

Any input moves a follower to `free` immediately, from any state. In `free` it waits for ink it
hasn't seen. A return then waits until the reader has been idle for the delay, 4 s by default,
and at least 1.2 s after the ink appeared, so a reader who has been idle for a minute still sees
the countdown before the camera moves. Ink that is already fully on the reader's screen doesn't
trigger a return. While a finger is down, nothing moves the camera.

Automatic moves follow van Wijk and Nuij's zoom-and-pan path ("Smooth and efficient zooming and
panning", 2003). Long moves zoom out on the way so the reader keeps their bearings. Each move eases
in and out, and its duration is set so the eased peak stays under the pan cap (1 screen width per
second) and the zoom cap. A move that would take longer than 3 s becomes a cut: the camera jumps
behind a 240 ms fade to paper. Small moves are stretched to at least 280 ms so they never snap.

While following, the camera holds still until the shared region leaves the screen, or shrinks
enough that zooming in by 1.4× or more would help. When it does move, it frames the region with
25% extra room, so the next few strokes fit without another move.

The code is split into small modules in `src/`. `lesson.ts`, `handwriting.ts` and `glyphs.ts`
script the presenter. `timeline.ts` says what is written at a given time. `framing.ts` picks
the shared region. `follow.ts` is the state machine above. `motion.ts` plans moves. `follower.ts`
combines them for one screen. `main.ts` wires the page. Everything except `main.ts`, `input.ts`,
`render.ts`, `screen.ts` and `ui.ts` runs without a browser.

## Tradeoffs measured

`node docs/follow/src/compare.ts` plays the whole 127 s lesson at 60 frames per second for each
setting, with a follower that never touches its screen. These are its results.

| Shared region | Screen | Moves | Cuts | Glide travel (screens) | Newest stroke on screen | Writing height |
|---|---|--:|--:|--:|--:|--:|
| Tablet screen | Call, 16:9 | 16 | 0 | 2.1 | 100% | 30 px |
| Tablet screen | Phone, portrait | 16 | 0 | 2.1 | 100% | 10 px |
| Calculation | Call, 16:9 | 24 | 1 | 4.6 | 98% | 61 px |
| Calculation | Phone, portrait | 15 | 1 | 3.9 | 98% | 19 px |
| Current line | Call, 16:9 | 31 | 1 | 8.3 | 97% | 68 px |
| Current line | Phone, portrait | 51 | 2 | 9.7 | 98% | 26 px |
| Pen | Call, 16:9 | 71 | 1 | 16.3 | 93% | 69 px |
| Pen | Phone, portrait | 67 | 2 | 15.1 | 97% | 22 px |

Mirroring the tablet travels least and never loses the writing, because the presenter already
keeps it on their own screen. It still makes 16 moves: each of the presenter's four pans slides the
region off the follower's screen several times, and the follower catches up in hops. On a call share
the writing is half the size of a framed calculation, and on a portrait phone it is too small to read. Framing the calculation doubles the writing size on a
call for about one move every five seconds. That is the default here.

Framing the line gives a portrait phone the largest writing, but the camera moves every two or three
seconds. A phone may want line framing while a laptop frames the calculation. Since each follower
fits the region itself, the presenter could share both and let each screen choose.

Chasing the pen moves the camera three times as often as framing the calculation and travels more
than three times as far. It is also the only strategy that loses the newest stroke more than 5% of
the time. It is in the page to show what to avoid.

Slack trades moves for writing size. On a call share framing the calculation, no slack makes 145
moves at 65 px, 25% makes 24 moves at 61 px, 50% makes 15 at 51 px and 100% makes 11 at 39 px.
Halving the pan cap to 0.5 screens per second turns more moves into cuts: two on the call share
and three on the phone, against one each at the default.

Zooming out on long moves doesn't make them faster at these distances. The zoom cap limits how
quickly the camera can pull back, so a move two screens long takes 3.2 s with the default zoom-out
and 3.0 s without it. The curved path only wins from about five screens, and moves that long are cuts
anyway. Its value is context: halfway through, the reader sees both ends of the trip.

Some things the numbers can't say. Whether a glide or a cut feels better needs people. So does the
right delay, and whether a countdown chip reassures or nags. The pan cap of one screen width per
second and the 3 s glide limit are starting guesses, not values from a study.

## Checks

From the repository root, after `npm ci`, `uv sync` and `uv run playwright install chromium`:

```sh
node --test docs/follow/test/                 # follow states, framing, motion caps, every screen shape
npx tsc -p docs/follow/tsconfig.json          # strict TypeScript, tests included
npx biome check docs/follow
uv run ruff format --check docs/follow && uv run ruff check docs/follow
uv run python docs/follow/browser_test.py     # builds the page and drives it in Chromium
```

The browser test opens the page with `?manual`, which stops the animation loop.
`window.__follow.step(ms)` then advances time, so the test is deterministic. It drags, scrolls,
taps the inset and presses keys with real input events. CI skips pull requests that touch only
`docs/`, so run these checks by hand.

## Limits

The presenter is scripted. There is no real pen input on the tablet view, no network and no second
device, so latency and dropped connections aren't simulated. The handwriting comes from a small
single-stroke font with per-glyph jitter. A real lesson will have messier writing and bigger
jumps around the board.
