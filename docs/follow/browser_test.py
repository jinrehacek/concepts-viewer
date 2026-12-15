"""Drive the follow camera playground in Chromium: build it, then pan, wait, return, freeze and resize.

Run from the repository root: uv run python docs/follow/browser_test.py
The page runs with ?manual, so time only moves when the test calls __follow.step(ms).
"""

import math
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

HERE = Path(__file__).parent
ROOT = HERE.parent.parent


def build(out: Path) -> None:
    """The README's recipe for files that open without a server."""
    for name in ('index.html', 'style.css'):
        (out / name).write_text((HERE / name).read_text())
    subprocess.run(
        ['npx', '--no-install', 'esbuild', 'docs/follow/src/main.ts', '--bundle', f'--outfile={out / "follow.js"}'],
        check=True,
        cwd=ROOT,
        capture_output=True,
    )


def state(page: Page) -> dict:
    return page.evaluate('() => JSON.parse(JSON.stringify(__follow.state()))')


def step(page: Page, ms: int) -> None:
    page.evaluate(f'() => __follow.step({ms})')


def reader(page: Page) -> dict:
    return state(page)['followers'][1]


def screen_point(page: Page, index: int, x: float, y: float) -> tuple[float, float]:
    """Page coordinates of a point given in the follower's device pixels."""
    canvas = page.locator(f'[data-follower="{index}"] canvas')
    box = canvas.bounding_box()
    assert box
    s = state(page)['followers'][index]
    w = (s['view']['x1'] - s['view']['x0']) * s['camera']['scale']
    h = (s['view']['y1'] - s['view']['y0']) * s['camera']['scale']
    return box['x'] + x * box['width'] / w, box['y'] + y * box['height'] / h


def board_point(f: dict, x: float, y: float) -> tuple[float, float]:
    """The board point under a device pixel of a follower."""
    cam, v = f['camera'], f['view']
    w, h = (v['x1'] - v['x0']) * cam['scale'], (v['y1'] - v['y0']) * cam['scale']
    return (x - w / 2) / cam['scale'] + cam['cx'], (y - h / 2) / cam['scale'] + cam['cy']


def drag(page: Page, index: int, dx: float, dy: float, release: bool = True) -> None:
    canvas = page.locator(f'[data-follower="{index}"] canvas')
    box = canvas.bounding_box()
    assert box
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    for i in range(1, 9):
        page.mouse.move(x + dx * i / 8, y + dy * i / 8)
    if release:
        page.mouse.up()


def ink_pixels(page: Page, index: int) -> int:
    """Dark pixels on a follower's canvas: a rough count of visible writing."""
    return page.evaluate(
        f"""() => {{
      const c = document.querySelector('[data-follower="{index}"] canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] < 90 && d[i + 2] < 120) n++;
      return n;
    }}"""
    )


def open_page(browser, site: Path, query: str = '?manual', **context) -> tuple[Page, list[str]]:
    page = browser.new_context(viewport={'width': 1500, 'height': 1000}, **context).new_page()
    errors: list[str] = []
    page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto((site / 'index.html').as_uri() + query)
    page.wait_for_selector('body[data-ready]')
    return page, errors


def test_writing_appears(page: Page) -> None:
    counts = []
    for t in (0, 4000, 40000):
        page.evaluate(f'() => __follow.seek({t})')
        step(page, 16)
        counts.append(ink_pixels(page, 0))
    assert counts[0] < 20 < counts[1] < counts[2], counts


def test_drag_takes_control_and_holding_blocks_return(page: Page) -> None:
    page.evaluate('() => __follow.seek(20000)')
    step(page, 3000)
    assert reader(page)['mode'] == 'following'
    before = reader(page)['camera']
    drag(page, 1, -120, -60, release=False)
    after = reader(page)
    assert after['mode'] == 'free' and after['holding'], after
    assert after['camera'] != before
    assert after['inset'] is not None, 'the inset appears while looking elsewhere'
    # Scrolling while the button is still down keeps the hold.
    page.mouse.wheel(0, 30)
    assert reader(page)['holding']
    held = reader(page)['camera']
    step(page, 12000)
    assert reader(page)['camera'] == held, 'nothing moves while the finger is down'
    page.mouse.up()
    assert not reader(page)['holding']


def test_delayed_return_then_cancel(page: Page) -> None:
    page.evaluate('() => __follow.seek(22000)')
    drag(page, 1, 0, 350)
    step(page, 200)
    s = reader(page)
    assert s['mode'] == 'pending' and 0 < s['returnIn'] <= 4000, s
    assert 'Returning in' in page.locator('[data-follower="1"] .chip').inner_text()
    # The countdown ticks without replacing the Return button, so focus on it survives.
    button = page.locator('[data-follower="1"] .chip button')
    button.focus()
    handle = button.element_handle()
    step(page, 500)
    assert handle.evaluate('b => b.isConnected && document.activeElement === b')
    step(page, 3000)
    assert reader(page)['mode'] == 'pending'
    waited = 3700  # 200 + 500 + 3000 ms stepped since the drag
    while reader(page)['mode'] == 'pending' and waited < 6000:
        step(page, 16)
        waited += 16
    assert reader(page)['mode'] == 'returning'
    assert 4000 <= waited <= 4300, waited
    step(page, 100)
    assert reader(page)['moving']
    # A wheel tick mid-return stops the move in the same frame.
    x, y = screen_point(page, 1, 100, 300)
    page.mouse.move(x, y)
    page.mouse.wheel(0, 40)
    s = reader(page)
    assert s['mode'] == 'free' and not s['moving'], s
    frozen_cam = s['camera']
    step(page, 16)
    assert reader(page)['camera'] == frozen_cam


def test_return_speed_stays_under_cap(page: Page) -> None:
    page.evaluate('() => __follow.seek(30000)')
    step(page, 3000)
    drag(page, 1, 0, -120)
    page.locator('[data-follower="1"] .chip button').click()
    assert reader(page)['mode'] == 'returning'
    step(page, 16)
    assert reader(page)['moveKind'] == 'glide', reader(page)
    cap = state(page)['settings']['limits']['maxPan']
    prev = reader(page)
    fastest = 0.0
    for _ in range(300):
        step(page, 16)
        cur = reader(page)
        width = (cur['view']['x1'] - cur['view']['x0']) * min(1, prev['camera']['scale'] / cur['camera']['scale'])
        moved = math.hypot(cur['camera']['cx'] - prev['camera']['cx'], cur['camera']['cy'] - prev['camera']['cy'])
        fastest = max(fastest, moved / width * 1000 / 16)
        prev = cur
        if cur['mode'] == 'following' and not cur['moving']:
            break
    assert reader(page)['mode'] == 'following'
    assert cap * 0.3 < fastest <= cap * 1.08, (fastest, cap)


def test_inset_tap_returns(page: Page) -> None:
    page.evaluate('() => __follow.seek(34000)')
    drag(page, 1, 0, 350)
    inset = reader(page)['inset']
    assert inset
    x, y = screen_point(page, 1, (inset['x0'] + inset['x1']) / 2, (inset['y0'] + inset['y1']) / 2)
    page.mouse.click(x, y)
    assert reader(page)['mode'] == 'returning'
    step(page, 4000)
    assert reader(page)['mode'] == 'following'


def test_keyboard(page: Page) -> None:
    page.locator('[data-follower="1"] canvas').focus()
    page.keyboard.press('ArrowRight')
    assert reader(page)['mode'] == 'free'
    page.keyboard.press('r')
    assert reader(page)['mode'] == 'returning'
    step(page, 4000)
    assert reader(page)['mode'] == 'following'


def test_wheel_zoom(page: Page) -> None:
    page.evaluate('() => __follow.seek(36000)')
    step(page, 3000)
    before = reader(page)
    # Whole page pixels, so the device point under the cursor is exactly the one the page sees.
    x, y = (round(c) for c in screen_point(page, 1, 120, 500))
    box = page.locator('[data-follower="1"] canvas').bounding_box()
    assert box
    w = (before['view']['x1'] - before['view']['x0']) * before['camera']['scale']
    h = (before['view']['y1'] - before['view']['y0']) * before['camera']['scale']
    dx, dy = (x - box['x']) * w / box['width'], (y - box['y']) * h / box['height']
    page.mouse.move(x, y)
    page.mouse.wheel(0, 100)
    after = reader(page)
    assert after['mode'] == 'free'
    assert abs(after['camera']['scale'] / before['camera']['scale'] - math.exp(-0.22)) < 1e-9
    b0, b1 = board_point(before, dx, dy), board_point(after, dx, dy)
    assert math.dist(b0, b1) < 1e-6, (b0, b1)
    # Zooming is clamped both ways.
    for _ in range(30):
        page.mouse.wheel(0, 100)
    assert abs(reader(page)['camera']['scale'] - 0.08) < 1e-9
    for _ in range(40):
        page.mouse.wheel(0, -100)
    assert abs(reader(page)['camera']['scale'] - 6) < 1e-9
    # Returning from a close zoom lands on the framed region, no closer than automatic framing allows.
    page.locator('[data-follower="1"] canvas').focus()
    page.keyboard.press('r')
    step(page, 50)
    assert reader(page)['moving']
    # A zoom mid-return stops it in the same frame.
    page.mouse.wheel(0, 100)
    assert not reader(page)['moving'] and reader(page)['mode'] == 'free'
    page.keyboard.press('r')
    step(page, 6000)
    f = reader(page)
    r, v = state(page)['region'], f['view']
    assert f['mode'] == 'following' and f['camera']['scale'] <= 1.6 + 1e-9, f
    assert v['x0'] <= r['x0'] and v['y0'] <= r['y0'] and v['x1'] >= r['x1'] and v['y1'] >= r['y1']


def test_zoom_keys(page: Page) -> None:
    page.locator('[data-follower="1"] canvas').focus()
    scale = reader(page)['camera']['scale']
    page.keyboard.press('+')
    assert abs(reader(page)['camera']['scale'] / scale - 1.25) < 1e-9
    page.keyboard.press('-')
    page.keyboard.press('-')
    assert abs(reader(page)['camera']['scale'] / scale - 0.8) < 1e-9
    assert reader(page)['mode'] == 'free'
    page.keyboard.press('r')
    step(page, 6000)


def test_freeze_holds_the_shared_view(page: Page) -> None:
    page.evaluate('() => __follow.seek(40000)')
    step(page, 3000)
    page.click('#freeze')
    held = state(page)['region']
    assert state(page)['frozen']
    page.evaluate('() => __follow.seek(75000)')
    step(page, 3000)
    s = state(page)
    assert s['region'] == held
    laptop = s['followers'][0]
    step(page, 2000)
    assert state(page)['followers'][0]['camera'] == laptop['camera'], 'followers stay with the frozen view'
    page.click('#freeze')
    step(page, 16)
    assert state(page)['region'] != held


def test_aspect_ratios(page: Page) -> None:
    for device_id, ratio in (('phone-landscape', 844 / 390), ('tablet-portrait', 800 / 1280), ('laptop', 1440 / 900)):
        page.select_option('[data-follower="0"] select', device_id)
        step(page, 5000)
        s = state(page)
        laptop = s['followers'][0]
        assert laptop['device'] == device_id
        r = s['region']
        v = laptop['view']
        assert v['x0'] <= r['x0'] and v['y0'] <= r['y0'] and v['x1'] >= r['x1'] and v['y1'] >= r['y1'], (
            device_id,
            v,
            r,
        )
        box = page.locator('[data-follower="0"] canvas').bounding_box()
        assert box and abs(box['width'] / box['height'] - ratio) < 0.03, (device_id, box)


def test_strategies(page: Page) -> None:
    page.check('input[value="mirror"]')
    step(page, 16)
    r = state(page)['region']
    assert state(page)['strategy'] == 'mirror'
    assert abs(r['x1'] - r['x0'] - 1280) < 1e-6 and abs(r['y1'] - r['y0'] - 800) < 1e-6
    page.check('input[value="line"]')
    step(page, 16)
    line = state(page)['region']
    assert line['x1'] - line['x0'] < 1280
    page.check('input[value="calculation"]')


def test_reduced_motion_cuts(browser, site: Path) -> None:
    page, errors = open_page(browser, site, reduced_motion='reduce')
    assert page.input_value('#style') == 'cut'
    page.evaluate('() => __follow.seek(30000)')
    step(page, 2000)
    drag(page, 1, 200, 0)
    page.keyboard.press('r')
    step(page, 32)
    s = reader(page)
    assert s['camera'] == s['goal'], 'a cut lands at once'
    assert not errors, errors
    page.context.close()


def test_pinch(browser, site: Path) -> None:
    """Two fingers on the phone reader, through Chromium's touch input."""
    page, errors = open_page(browser, site, has_touch=True)
    page.evaluate('() => { __follow.seek(30000); __follow.step(3000); }')
    page.evaluate("""() => {
      window.touches = 0;
      document.querySelector('[data-follower="1"] canvas').addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch') window.touches++;
      });
    }""")
    box = page.locator('[data-follower="1"] canvas').bounding_box()
    assert box
    cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    before = reader(page)
    cdp = page.context.new_cdp_session(page)

    def touch(kind: str, spread: float) -> None:
        points = (
            []
            if kind == 'touchEnd'
            else [
                {'x': cx - spread, 'y': cy, 'id': 1},
                {'x': cx + spread, 'y': cy, 'id': 2},
            ]
        )
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': points})

    touch('touchStart', 20)
    for spread in range(24, 64, 4):
        touch('touchMove', spread)
    mid = reader(page)
    assert mid['holding'] and mid['mode'] == 'free', mid
    touch('touchEnd', 0)
    after = reader(page)
    assert page.evaluate('window.touches') == 2
    ratio = after['camera']['scale'] / before['camera']['scale']
    assert 2.4 < ratio < 3.6, ratio
    assert not after['holding']
    assert not errors, errors
    page.context.close()


def test_runs_in_real_time(browser, site: Path) -> None:
    page, errors = open_page(browser, site, query='')
    page.wait_for_function('() => __follow.state().t > 500')
    page.click('#play')
    t = state(page)['t']
    page.wait_for_timeout(300)
    assert state(page)['t'] == t, 'pause stops the lesson'
    assert not errors, errors
    page.context.close()


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        site = Path(tmp)
        build(site)
        browser = p.chromium.launch()
        page, errors = open_page(browser, site)
        for check in (
            test_writing_appears,
            test_drag_takes_control_and_holding_blocks_return,
            test_delayed_return_then_cancel,
            test_return_speed_stays_under_cap,
            test_inset_tap_returns,
            test_keyboard,
            test_wheel_zoom,
            test_zoom_keys,
            test_freeze_holds_the_shared_view,
            test_aspect_ratios,
            test_strategies,
        ):
            check(page)
            print('ok', check.__name__)
        assert not errors, errors
        test_reduced_motion_cuts(browser, site)
        print('ok test_reduced_motion_cuts')
        test_pinch(browser, site)
        print('ok test_pinch')
        test_runs_in_real_time(browser, site)
        print('ok test_runs_in_real_time')
        browser.close()


if __name__ == '__main__':
    main()
