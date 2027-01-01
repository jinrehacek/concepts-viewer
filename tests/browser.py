"""Exercise the real HTTP app and WebGL viewer against disposable data."""

import io
import os
import tempfile

from PIL import Image
from playwright.sync_api import sync_playwright

from editing_gestures import editing_gestures


def pen(page, points):
    """Draw with a pressure-sensitive pen. Playwright's mouse has no pressure, so this goes through CDP."""
    cdp = page.context.new_cdp_session(page)

    def send(kind, x, y, force, buttons=1):
        cdp.send(
            'Input.dispatchMouseEvent',
            dict(type=kind, x=x, y=y, button='left', buttons=buttons, clickCount=1, pointerType='pen', force=force),
        )

    x, y, force = points[0]
    send('mousePressed', x, y, force)
    for x, y, force in points[1:]:
        send('mouseMoved', x, y, force)
    send('mouseReleased', x, y, 0, 0)
    cdp.detach()


def tablet_input(page, note, api, mode):
    page.goto(note + '?ink=' + mode)
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('[data-tool=pen]')
    page.evaluate("""() => {
      const canvas = document.querySelector('#c');
      window.report = (type, x, y, id = 31, buttons = 1, bundle = []) => {
        const init = {pointerType: id === 31 ? 'pen' : 'touch', pointerId: id,
                      clientX: x, clientY: y, pressure: 0, buttons, button: buttons & 32 ? 5 : buttons & 2 ? 2 : 0};
        const event = new PointerEvent(type, init);
        if (bundle.length) event.getCoalescedEvents = () =>
          bundle.map(clientX => new PointerEvent(type, {...init, clientX}));
        canvas.dispatchEvent(event);
      };
      report('pointerdown', 320, 220, 32);
      report('pointerdown', 300, 180);
      report('pointerrawupdate', 320, 180);
      const tip = document.querySelector('#inkTip');
      window.firstTip = tip.hasAttribute('d') ? tip.getPointAtLength(tip.getTotalLength()).x : null;
      report('pointerdown', 380, 240, 33);
      report('pointermove', 500, 180, 31, 1, [340, 380, 420, 460, 500]);
      report('pointerrawupdate', 540, 180);
      report('pointerup', 380, 240, 33, 0);
    }""")
    assert page.evaluate('window.firstTip') == (320 if mode == 'raw' else None)
    assert page.locator('#inkTip').evaluate('t => t.getPointAtLength(t.getTotalLength()).x') == (
        540 if mode == 'raw' else 500
    )
    page.wait_for_function("""() => {
      const c = document.querySelector('#inkC');
      return c.getContext('2d').getImageData(370, 180, 1, 1).data[3] > 0;
    }""")
    # The preview must reach the newest coalesced report before the pen lifts.
    tip = Image.open(io.BytesIO(page.screenshot(clip=dict(x=539 if mode == 'raw' else 499, y=179, width=2, height=2))))
    assert min(sum(rgb[:3]) for rgb in tip.get_flattened_data()) < 220, 'ink trails the pen'
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.evaluate("report('pointerup', 500, 180, 31, 0)")
    page.wait_for_function("() => document.querySelector('#inkHud')?.textContent.includes('pen up ')")
    assert 'raw 2 ·' in page.locator('#inkHud').inner_text()
    # The WebGL board takes over after the pause.
    page.wait_for_function("""() => !document.querySelector('#inkTip').hasAttribute('stroke') &&
        document.querySelector('#inkC').getContext('2d').getImageData(370, 180, 1, 1).data[3] === 0""")
    ink = api.get(note + 'edits.json').json()['ink']
    assert len(ink) == 1 and len(ink[0]['p']) == 14 and 'q' not in ink[0], ink
    if mode == 'raw':
        with page.expect_response(lambda r: r.request.method == 'PUT'):
            page.click('#undo')
        return ink[0]['p']
    saved_points = ink[0]['p']
    page.click('[data-tool=marker]')
    page.click('.swatch >> nth=1')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        pen(page, [(300, 260, 0.2), (500, 260, 0.9)])
    ink = api.get(note + 'edits.json').json()['ink']
    assert any(i['c'] == 0x5A63EC7B and 'q' not in i for i in ink), ink
    page.click('[data-tool=pen]')
    assert page.locator('.swatch.on').get_attribute('aria-label') == 'Black'
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.evaluate("""() => {
          report('pointerdown', 400, 150, 31, 32);
          report('pointermove', 400, 290, 31, 32);
          report('pointerup', 400, 290, 31, 0);
        }""")
    # The eraser end cuts through both strokes and leaves the ends on either side.
    pieces = api.get(note + 'edits.json').json()['ink']
    assert (
        len(pieces) == 4 and all(i['s'] for i in pieces) and not {i['id'] for i in ink} & {i['id'] for i in pieces}
    ), pieces
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    assert api.get(note + 'edits.json').json()['ink'] == ink
    # A second stroke must leave the first visible without a full-board redraw.
    page.evaluate("""() => {
      for (const y of [300, 330]) {
        report('pointerdown', 320, y);
        report('pointermove', 430, y);
        report('pointerup', 430, y, 31, 0);
      }
      const ctx = document.querySelector('#inkC').getContext('2d');
      for (const y of [300, 330]) {
        if (!ctx.getImageData(360, y, 1, 1).data[3]) throw Error('missing stroke during burst');
      }
    }""")
    # The burst may go out in a save of its own before the undo, so wait for the undo's.
    page.keyboard.press('Control+z')
    for _ in range(50):
        if len(api.get(note + 'edits.json').json()['ink']) == 3:
            break
        page.wait_for_timeout(100)
    assert len(api.get(note + 'edits.json').json()['ink']) == 3
    # Holding the side button mid-stroke erases, and letting go writes again.
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.evaluate("""() => {
          report('pointerdown', 320, 400);
          report('pointermove', 420, 400);
          report('pointermove', 420, 380, 31, 3);
          report('pointermove', 380, 410, 31, 3);
          report('pointermove', 340, 440, 31, 1);
          report('pointermove', 420, 440, 31, 1);
          report('pointerup', 420, 440, 31, 0);
        }""")
    page.wait_for_function('() => window.__viewer.state().ink === 5')
    after = api.get(note + 'edits.json').json()['ink']
    assert len(after) == 5 and sum(i['s'] for i in after) == 1, after
    # With the side button held, a hovering pen doesn't erase. It erases once the nib touches, and stops when it lifts.
    # Undo waits for the pen: the live cuts aren't recorded yet.
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.evaluate(
            "() => { report('pointerdown', 300, 560); report('pointermove', 500, 560); "
            "report('pointerup', 500, 560, 31, 0); }"
        )
    page.wait_for_function('() => window.__viewer.state().ink === 6')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        during = page.evaluate("""async () => {
          const frames = async () => {
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
          };
          const ink = () => window.__viewer.state().ink, seen = [];
          report('pointerdown', 450, 520, 31, 2);
          report('pointermove', 450, 600, 31, 2);
          await frames(); seen.push(ink());
          report('pointermove', 350, 520, 31, 2);
          report('pointermove', 350, 530, 31, 3);
          report('pointermove', 350, 600, 31, 3);
          await frames(); seen.push(ink());
          dispatchEvent(new KeyboardEvent('keydown', {key: 'z', ctrlKey: true}));
          seen.push(ink());
          report('pointermove', 350, 610, 31, 2);
          report('pointermove', 420, 520, 31, 2);
          report('pointermove', 420, 600, 31, 2);
          await frames(); seen.push(ink());
          report('pointerup', 420, 600, 31, 0);
          return seen;
        }""")
    assert during == [6, 7, 7, 7], during
    assert len(api.get(note + 'edits.json').json()['ink']) == 7
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    assert len(api.get(note + 'edits.json').json()['ink']) == 6
    return saved_points


def pressure_curve(page, note, api, mode=None):
    page.goto(note + ('?ink=' + mode if mode else ''))
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('[data-tool=pen]')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        tip = page.evaluate("""() => {
          const canvas = document.querySelector('#c'), start = performance.now() - 48;
          const send = (type, i) => {
            const event = new PointerEvent(type, {
              pointerType: 'pen', pointerId: 55, buttons: type === 'pointerup' ? 0 : 1,
              clientX: 300 + 4*i, clientY: 240 + Math.min(i, 12-i)**2, pressure: .1 + .06*i,
            });
            Object.defineProperty(event, 'timeStamp', {value: start + 4*i});
            canvas.dispatchEvent(event);
          };
          send('pointerdown', 0);
          for (let i = 1; i <= 12; i++) {
            send('pointerrawupdate', i);
            send('pointermove', i);
          }
          const tip = document.querySelector('#inkTip');
          const end = tip.getPointAtLength(tip.getTotalLength()).x;
          send('pointerup', 12);
          return end;
        }""")
    sizes = page.evaluate("""() => ['c', 'inkC'].map(id => {
        const c = document.getElementById(id);
        return [c.width, c.height];
    })""")
    assert sizes[0] == [2303, 1194], sizes
    assert sizes[1] == ([1316, 682] if mode is None else sizes[0]), sizes
    if mode is None:
        assert not page.locator('#inkHud').count()
    if mode in (None, 'predict'):
        assert 348 < tip <= 358, tip
    else:
        assert abs(tip - 348) < 0.001, tip
    ink = api.get(note + 'edits.json').json()['ink']
    assert len(ink) == 1 and len(ink[0]['p']) == 28 and len(set(ink[0]['q'])) > 5
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    return ink[0]['p'], ink[0]['q'], ink[0]['w']


def stroke_handoff(page, note, api):
    """Both WebGL passes must follow the midpoint curve, even with alternating pen jitter."""
    page.goto(note)
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('[data-tool=pen]')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        deviation = page.evaluate("""async () => {
          const g = await import('/static/viewer/geometry.js');
          const d = await import('/static/viewer/document.js');
          __viewer.jump(1000, 1000, .3);
          const send = (type, i) => document.querySelector('#c').dispatchEvent(new PointerEvent(type, {
            pointerId: 55, pointerType: 'pen', buttons: type === 'pointerup' ? 0 : 1,
            clientX: 240 + 3*i, clientY: 240 + (i%2 ? 1.5 : -1.5), pressure: .5
          }));
          send('pointerdown', 0);
          for (let i = 1; i <= 80; i++) send('pointermove', i);
          send('pointerup', 80);
          const s = d.strokeCount() - 1;
          return [g.rangeMain, g.rangeLite].map(ranges => {
            const [start, count] = ranges[s];
            let worst = 0;
            for (let i = start; i < start + count; i++) {
              const x = (g.data[i*d.STRIDE] - 1000)*.3 + innerWidth/2;
              const y = (g.data[i*d.STRIDE+1] - 1000)*.3 + innerHeight/2;
              if (x > 300 && x < 450) worst = Math.max(worst, Math.abs(y - 240));
            }
            return worst;
          });
        }""")
    # At steady state each quadratic peaks halfway between the centre and its control point.
    assert all(0.35 < peak < 0.5 for peak in deviation), deviation
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')

    # Zero filtering leaves the last sample at contact. The three-point curve
    # crosses (375, 325), with no leftover midpoint arc at (400, 350).
    page.click('#smooth')
    page.click('#smoothing summary')
    page.locator('#response').fill('0')
    page.keyboard.press('Escape')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        pixels = page.evaluate("""() => {
          __viewer.jump(1000, 1000, 1);
          const send = (type, x, y) => document.querySelector('#c').dispatchEvent(new PointerEvent(type, {
            pointerId: 55, pointerType: 'pen', buttons: type === 'pointerup' ? 0 : 1,
            clientX: x, clientY: y, pressure: .5
          }));
          send('pointerdown', 300, 300);
          send('pointermove', 400, 300);
          send('pointermove', 400, 400);
          send('pointerup', 400, 400);
          const ctx = document.querySelector('#inkC').getContext('2d');
          return [[375,325],[400,350]].map(([x,y]) => ctx.getImageData(x,y,1,1).data[3]);
        }""")
    assert pixels[0] > 0 and pixels[1] == 0, pixels
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    page.evaluate("localStorage.removeItem('penResponse')")


def writing_tools(page, note, api):
    page.goto(note)
    page.wait_for_selector('#c.ready')
    page.evaluate('window.__viewer.jump(55, -70, 4)')
    page.click('#pick')
    page.click('[data-tool=select]')
    page.mouse.click(640, 360)
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.locator('#size').fill('4.6')
    page.click('#layersButton')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('[aria-label="Move to Annotations"]')
    state = api.get(note + 'edits.json').json()
    assert state['widths'] == {'0': 4.6} and state['assignments'] == {'0': 'notes'}, state
    page.reload()
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.mouse.click(640, 360)
    assert page.inner_text('#sizeValue') == '4.6 mm'
    page.click('#toLayer')
    assert page.inner_text('#layers .phead span') == 'Move 1 stroke to…'
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('[aria-label="Use Layer 1"]')
    page.click('[data-tool=eraser]')
    # The fixture has a single imported line through the centre of the viewport.
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.mouse.click(640, 360)
    state = api.get(note + 'edits.json').json()
    assert state['hidden'] == [0] and len(state['ink']) == 2, state
    assert all(i['layer'] == 'layer-0' and i['q'] and i['s'] for i in state['ink'])
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    assert not api.get(note + 'edits.json').json()['ink']
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#redo')
    assert api.get(note + 'edits.json').json()['ink'] == state['ink']
    page.click('#layersButton')
    page.click('[aria-label="Lock Layer 1"]')
    page.once('dialog', lambda d: d.accept('Practice'))
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#addLayer')
    page.click('[aria-label="Use Practice"]')
    page.click('[data-tool=pen]')
    assert page.inner_text('#sizeValue') == '5.2 mm'
    page.locator('#size').fill('3.7')
    # Save the width, wander off, and come back with one tap.
    page.click('#keepWidth')
    assert page.locator('#presets').inner_text().split() == ['1.5', '3.0', '3.7', '5.2']
    page.click('#presets >> text=1.5')
    assert page.inner_text('#sizeValue') == '1.5 mm'
    page.click('#presets >> text=3.7')
    page.click('#wheelButton')
    assert page.get_attribute('#copic', 'aria-pressed') == 'true'
    mid = page.locator('#fan').bounding_box()['height'] / 2
    page.mouse.click(586, mid)
    assert page.inner_text('#colorCode') == 'B24' and page.input_value('#hex') == '#65a4fb'
    # Rotate one spoke clockwise. Only the next tap should change the pen.
    page.mouse.move(586, mid)
    page.mouse.down()
    page.mouse.move(584, mid + 46, steps=4)
    page.mouse.up()
    assert page.inner_text('#colorCode') == 'B24'
    page.mouse.click(586, mid)
    assert page.inner_text('#colorCode') == 'B12'
    page.click('#fanDone')
    assert not page.is_visible('#fan')
    page.click('#wheelButton')
    page.fill('#hex', 'R29')
    page.press('#hex', 'Enter')
    assert page.inner_text('#colorCode') == 'R29'
    page.fill('#hex', '#ff8800')
    page.press('#hex', 'Enter')
    page.click('#keepColor')
    page.evaluate("document.getElementById('colors').hidePopover()")
    assert page.locator('.swatch.on').get_attribute('data-c') == str(0xFF0088FF)
    page.click('#smooth')
    page.focus('#smoothing summary')
    page.keyboard.press('Space')
    assert page.is_visible('#response')
    for shortcut in ('v', 'r', 'e'):
        page.keyboard.press(shortcut)
        assert not page.locator('#smoothing:popover-open').count()
        if shortcut == 'e':
            page.click('#pick')
        page.click('[data-tool=pen]')
        page.click('#smooth')
    assert page.input_value('#response') == '30'
    page.locator('#response').fill('72')
    assert page.input_value('#strength') == '0'
    page.locator('#strength').fill('100')
    assert page.input_value('#response') == '72'
    assert page.inner_text('#smooth') == 'Leash 100%'
    page.keyboard.press('Escape')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        pen(page, [(350, 200, 0.2), (450, 320, 0.5), (550, 200, 0.9)])
    state = api.get(note + 'edits.json').json()
    stroke = state['ink'][-1]
    assert len(stroke['p']) == 4 and stroke['p'][1] == stroke['p'][3], stroke
    assert stroke['w'] == 3.7 and state['layers'][stroke['layer']] == 'Practice'
    assert stroke['c'] == 0xFF0088FF, hex(stroke['c'])
    page.reload()
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('[data-tool=pen]')
    assert page.inner_text('.preset.on') == '3.7' and page.inner_text('#smooth') == 'Leash 100%'
    assert page.locator('.swatch.on').get_attribute('data-c') == str(0xFF0088FF)
    # The left of the hue ring is cyan, at the saved colour's full shade.
    page.click('#wheelButton')
    copic_size = page.locator('#fan').bounding_box()['width']
    page.click('#hsl')
    box = page.locator('#wheel').bounding_box()
    assert copic_size >= 600 and box['width'] <= 280
    # The base of the triangle runs from white to black. Drag to its midpoint.
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] * 0.70)
    page.mouse.up()
    assert page.input_value('#hex') == '#808080'
    page.mouse.click(box['x'] + box['width'] * 0.05, box['y'] + box['height'] / 2)
    page.evaluate("document.getElementById('colors').hidePopover()")
    style = page.get_attribute('#wheelButton', 'style')
    assert style.replace(' ', '') == '--now:rgb(0,255,255);', style
    assert 'on' in page.get_attribute('#wheelButton', 'class').split()
    page.click('#layersButton')
    page.click('[aria-label="Hide Practice"]')
    assert page.is_visible('[aria-label="Unlock Layer 1"]')
    page.click('#layersButton')
    page.click('[data-tool=eraser]')
    page.click('#whole')

    # The first pass crosses hidden ink and a locked imported fragment.
    def sweep():
        page.mouse.move(500, 140)
        page.mouse.down()
        page.mouse.move(500, 580)
        page.mouse.up()

    sweep()
    assert page.evaluate('window.__viewer.state().ink') == 3
    page.click('#layersButton')
    page.click('[aria-label="Show Practice"]')
    page.click('#layersButton')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        sweep()
    assert api.get(note + 'edits.json').json()['ink'] == state['ink'][:2]


def imported_layers(page, note):
    page.goto(note)
    page.wait_for_selector('#c.ready')
    page.evaluate('window.__viewer.jump(55, -70, 4)')
    page.click('#pick')
    page.click('#layersButton')
    assert page.locator('#layerList .label').all_text_contents() == ['Annotations', 'Layer 3', 'Writing', 'Draft']
    assert page.is_visible('[aria-label="Show Draft"]')
    assert page.is_visible('[aria-label="Unlock Draft"]')
    page.click('[aria-label="Hide Writing"]')
    page.click('#layersButton')
    page.mouse.click(640, 360)
    assert page.evaluate('window.__viewer.selected.strokes') == 0
    page.click('#layersButton')
    page.click('[aria-label="Show Draft"]')
    page.click('[aria-label="Unlock Draft"]')
    page.click('#layersButton')
    page.mouse.click(640, 360)
    assert page.evaluate('window.__viewer.selected.strokes') == 1
    page.reload()
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('#layersButton')
    assert page.is_visible('[aria-label="Hide Draft"]')
    assert page.is_visible('[aria-label="Show Writing"]')


def replay_cut(page, note, api):
    meta = api.get(note + 'notes.json').json()
    ink = [
        dict(id=str(n), p=[0, y, 100, y], w=2, c=0xFF000000, t=t)
        for n, (y, t) in enumerate([(-40, 10), (-50, 10), (-60, 20)])
    ]
    result = api.put(
        '/api/notes/' + meta['id'] + '/edits',
        data={'ink': ink},
        headers={
            'X-Concepts-Action': '1',
            'X-Edits-Rev': '0',
            'X-Concepts-Drawing': meta.get('generation', meta['fingerprint']),
        },
    )
    assert result.ok
    page.goto(note)
    page.wait_for_selector('#c.ready')
    page.evaluate('window.__viewer.jump(80, -40, 4)')
    page.click('#pick')
    page.click('[data-tool=eraser]')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.mouse.click(640, 360)
    saved = api.get(note + 'edits.json').json()['ink']
    assert len(saved) == 4 and [i['t'] for i in saved[-2:]] == [10, 10]
    for reload in (False, True):
        if reload:
            page.reload()
            page.wait_for_selector('#c.ready')
        ranks = page.evaluate("""async () => {
          const d = await import('/static/viewer/document.js');
          return d.rank.filter((_, s) => !d.hidden.has(s));
        }""")
        assert ranks == [0, 2, 3, 1, 1], ranks


def erase_frames(page, note, api):
    """Erasing applies once a frame while the pen moves. Scrubbing along a stroke must not pile up copies."""
    meta = api.get(note + 'notes.json').json()
    ink = [dict(id='line', p=[0, 0, 100, 0], w=2, c=0xFF000000, t=5)]
    assert api.put(
        '/api/notes/' + meta['id'] + '/edits',
        data={'ink': ink},
        headers={
            'X-Concepts-Action': '1',
            'X-Edits-Rev': '0',
            'X-Concepts-Drawing': meta.get('generation', meta['fingerprint']),
        },
    ).ok
    page.goto(note)
    page.wait_for_selector('#c.ready')
    page.evaluate('window.__viewer.jump(50, 0, 6)')
    page.click('#pick')
    page.click('[data-tool=eraser]')
    page.click('#partial')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        grown = page.evaluate("""async () => {
          const d = await import('/static/viewer/document.js'), before = d.strokeCount();
          const canvas = document.querySelector('#c'), frame = () => new Promise(requestAnimationFrame);
          const send = (type, x, y, buttons) => canvas.dispatchEvent(new PointerEvent(type, {
            pointerType: 'mouse', pointerId: 1, isPrimary: true, clientX: x, clientY: y, buttons, button: 0}));
          // Cross the line once, slowly. The cut widens until the eraser is centred on the line,
          // then later frames must leave the pieces alone.
          send('pointerdown', 600, 300, 1);
          for (let y = 304; y <= 420; y += 4) { send('pointermove', 600, y, 1); await frame(); }
          send('pointerup', 600, 420, 0);
          return d.strokeCount() - before;
        }""")
    pieces = api.get(note + 'edits.json').json()['ink']
    assert len(pieces) == 2 and all(i['s'] for i in pieces), pieces
    assert grown <= 4, f'{grown} strokes made over 30 frames for {len(pieces)} pieces'
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    assert [(i['id'], i['p']) for i in api.get(note + 'edits.json').json()['ink']] == [('line', [0, 0, 100, 0])]
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#redo')
    assert api.get(note + 'edits.json').json()['ink'] == pieces


def same_state(local, stored):
    """The viewer's snapshot and the saved file describe the same drawing."""

    def norm(s):
        out = {k: s.get(k, {}) for k in ('strokes', 'images', 'layers', 'assignments', 'widths')}
        out['colors'] = {k: v & 0xFFFFFFFF for k, v in s.get('colors', {}).items()}
        out['hidden'] = sorted(s.get('hidden', []))
        out['hiddenImages'] = sorted(s.get('hiddenImages', []))
        out['ink'] = sorted(
            (dict(i, c=i['c'] & 0xFFFFFFFF, p=[round(v, 2) for v in i['p']]) for i in s.get('ink', [])),
            key=lambda i: i['id'],
        )
        return out

    return norm(local) == norm(stored)


def remote_edits(browser, url, note, api):
    """Every edit A saves reaches B in place: no reload, no ghost ink, and B's undo stays B's."""
    context = browser.new_context(base_url=url)
    a, b = context.new_page(), context.new_page()
    for page in a, b:
        page.set_default_timeout(8000)
        page.goto(note)
        page.wait_for_selector('#c.ready')
        page.evaluate('window.__viewer.jump(55, -70, 4)')
        page.evaluate('window.originalViewer = window.__viewer')
        page.click('#pick')
        page.click('[data-tool=pen]')

    def pixel(page, x, y):
        shot = Image.open(io.BytesIO(page.screenshot(clip=dict(x=x, y=y, width=1, height=1))))
        return sum(shot.convert('RGB').getpixel((0, 0)))

    def saved(action):
        with a.expect_response(lambda r: r.request.method == 'PUT') as response:
            action()
        rev = response.value.json()['rev']
        b.wait_for_function(f'() => window.__viewer.rev() === {rev}')
        assert b.evaluate("window.originalViewer === window.__viewer && !sessionStorage.getItem('concepts-rejoin')"), (
            'B reloaded'
        )
        assert same_state(b.evaluate('window.__viewer.edits()'), api.get(note + 'edits.json').json())

    assert pixel(b, 1000, 150) > 600 and pixel(b, 1000, 450) > 600
    with b.expect_response(lambda r: r.request.method == 'PUT'):
        pen(b, [(300, 600, 0.5), (400, 600, 0.5)])
    saved(lambda: pen(a, [(x, 150, 0.5) for x in range(900, 1101, 20)]))
    a.click('[data-tool=select]')
    a.mouse.click(1000, 150)
    assert a.evaluate('window.__viewer.selected.strokes') == 1
    saved(lambda: a.click('.swatch >> nth=2'))
    saved(lambda: a.locator('#size').fill('8'))
    assert b.evaluate('window.__viewer.edits().ink.find(i => i.p[0] > 100).w') == 8

    def drag():
        a.mouse.move(1000, 150)
        a.mouse.down()
        a.mouse.move(1000, 450, steps=6)
        a.mouse.up()

    saved(drag)
    b.wait_for_timeout(100)
    assert pixel(b, 1000, 150) > 600, 'B still shows the stroke where it was'
    assert pixel(b, 1000, 450) < 500, "B doesn't show the stroke where it went"
    saved(lambda: a.keyboard.press('Delete'))
    assert b.evaluate('window.__viewer.state().ink') == 1
    saved(lambda: a.keyboard.press('Control+z'))
    assert b.evaluate('window.__viewer.state().ink') == 2
    # Imported ink: recolour and move everything.
    a.mouse.move(40, 40)
    a.mouse.down()
    for x, y in [(1240, 40), (1240, 620), (40, 620), (40, 40)]:
        a.mouse.move(x, y, steps=4)
    a.mouse.up()
    assert a.evaluate('window.__viewer.selected.strokes') == 3
    saved(lambda: a.click('.swatch >> nth=1'))
    saved(lambda: a.keyboard.press('ArrowRight'))
    assert b.evaluate('Object.keys(window.__viewer.edits().strokes).length') == 1
    # A partial erase cuts A's stroke in two. B places the pieces at the original's replay position.
    a.click('[data-tool=eraser]')
    saved(lambda: a.mouse.click(1008, 450))
    assert b.evaluate('window.__viewer.state().ink') == 3
    with b.expect_response(lambda r: r.request.method == 'PUT'):
        b.keyboard.press('Control+z')
    ink = api.get(note + 'edits.json').json()['ink']
    # Only A's two eraser pieces remain.
    assert len(ink) == 2 and all('replaySource' in i for i in ink), ink
    # Recolouring the lower of two crossing strokes keeps it underneath on B too.
    with b.expect_response(lambda r: r.request.method == 'PUT') as response:
        pen(b, [(x, 300, 0.5) for x in range(300, 401, 20)])
    a.wait_for_function(f'() => window.__viewer.rev() >= {response.value.json()["rev"]}')
    a.click('[data-tool=pen]')
    saved(lambda: pen(a, [(350, y, 0.5) for y in range(250, 351, 20)]))
    a.click('[data-tool=select]')
    a.mouse.click(310, 300)
    assert a.evaluate('window.__viewer.selected.strokes') == 1
    saved(lambda: a.click('.swatch >> nth=2'))
    b.wait_for_timeout(100)
    assert pixel(a, 350, 300) < 150, "A's later stroke should cover the crossing"
    assert pixel(b, 350, 300) < 150, 'B drew the recoloured stroke on top'

    # Following: B fits A's view, and leaves when it moves on its own.
    b.wait_for_function("() => document.querySelector('#edit .people .n').textContent === '2'")
    b.click('#edit .people')
    b.click('#peerList .row')
    a.evaluate('window.__viewer.jump(300, 200, 6)')
    b.wait_for_function('() => Math.abs(__viewer.view.cx - 300) < 1 && Math.abs(__viewer.view.z - 6) < .01')
    assert b.evaluate("document.querySelector('#edit .people').classList.contains('on')")
    # B keeps up while A pans, not only once A stops.
    a.evaluate("""() => { window.panning = true; let n = 0; const t = setInterval(() => {
        __viewer.jump(300 + 4 * ++n, 200, 6); if (n === 100) { clearInterval(t); window.panning = false; } }, 16); }""")
    b.wait_for_function('() => __viewer.view.cx > 340')
    assert a.evaluate('window.panning'), 'B only moved once A stopped panning'
    a.wait_for_function('() => !window.panning')
    b.wait_for_function('() => Math.abs(__viewer.view.cx - 700) < 1')
    b.mouse.move(640, 360)
    b.mouse.wheel(0, 200)
    b.wait_for_function("() => !document.querySelector('#edit .people').classList.contains('on')")
    a.evaluate('window.__viewer.jump(-300, 200, 6)')
    b.wait_for_timeout(300)
    assert b.evaluate('__viewer.view.cx') > 0
    a.close()
    b.wait_for_function("() => document.querySelector('#edit .people').hidden")
    context.close()


def narrow_strip(browser, url, note):
    """Six saved colours still fit a phone: every swatch and the colour wheel stay on screen."""
    page = browser.new_page(base_url=url, viewport=dict(width=390, height=844))
    page.goto(note)
    page.evaluate(
        "localStorage.setItem('colors:pen', "
        'JSON.stringify([0xff0000aa, 0xff00aa00, 0xffaa0000, 0xff00aaaa, 0xffaa00aa, 0xffaaaa00]))'
    )
    page.reload()
    page.wait_for_selector('#c.ready')
    page.click('#pick')
    page.click('[data-tool=pen]')
    boxes = page.evaluate("""() => [...document.querySelectorAll('#swatches button')].map(b => {
      const r = b.getBoundingClientRect(); return [r.left, r.right]; })""")
    assert len(boxes) == 11 and all(left >= 0 and right <= 390 for left, right in boxes), boxes
    page.close()


def shortcuts_dialog(page, note):
    """The React shortcuts dialog opens from ? and the menu, keeps viewer keys quiet and closes on Esc in place."""
    page.goto(note)
    page.wait_for_selector('#c.ready')
    dialog = page.get_by_role('dialog', name='Keyboard shortcuts')
    page.keyboard.press('?')
    dialog.wait_for()
    # Tailwind and the viewer's colours both reached the React markup.
    assert page.evaluate("""() => {
      const box = getComputedStyle(document.querySelector('[data-ui-modal]'));
      const bar = getComputedStyle(document.querySelector('#view'));
      return box.position === 'fixed' && box.backgroundColor === bar.backgroundColor;
    }""")
    page.keyboard.press('e')
    assert page.is_hidden('#edit')
    page.keyboard.press('Escape')
    dialog.wait_for(state='detached')
    assert page.evaluate('location.pathname') == note and page.is_visible('#view')
    page.click('#bMore')
    page.click('#mKeys')
    dialog.wait_for()
    page.get_by_role('button', name='Close').click()
    dialog.wait_for(state='detached')
    assert page.is_hidden('#menu') and page.is_visible('#view')
    # An open popover would sit in the top layer, over the dialog. Opening the dialog closes it.
    page.click('#pick')
    page.click('#layersButton')
    page.wait_for_selector('#layers:popover-open')
    page.keyboard.press('?')
    dialog.wait_for()
    assert page.evaluate("!document.querySelector(':popover-open')")
    page.keyboard.press('Escape')
    dialog.wait_for(state='detached')
    page.click('#done')


def gallery(browser, url):
    page = browser.new_page(base_url=url, viewport=dict(width=390, height=844), has_touch=True)
    page.set_default_timeout(8000)
    page.goto('/')
    page.wait_for_selector('#list a')
    page.tap('#newFolder')
    page.get_by_label('Folder name').fill('Lessons')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.keyboard.press('Enter')
    page.tap('.folder a')
    page.wait_for_selector('#back')
    page.tap('#newDrawing')
    page.get_by_label('Drawing name').fill('New board')
    page.get_by_role('button', name='Create').tap()
    page.wait_for_selector('#c.ready')
    page.tap('#pick')
    page.tap('[data-tool=pen]')
    pen(page, [(80, 320, 0.5), (240, 460, 0.5)])
    page.wait_for_function('() => __viewer.state().ink === 1')
    page.tap('#undo')
    assert page.evaluate('__viewer.state().ink') == 0
    page.tap('#redo')
    page.tap('#done')
    page.tap('#home')
    page.wait_for_selector('#back')
    assert page.inner_text('h1') == 'Lessons'
    page.wait_for_function("() => document.querySelector('.paper img')?.naturalWidth > 0")
    page.tap('#back')
    page.wait_for_selector('.folder a')
    page.fill('#search', 'new BOARD')
    assert page.inner_text('.note small') == 'Lessons'
    page.tap('.note a')
    page.wait_for_selector('#c.ready')
    assert page.evaluate('__viewer.state().ink') == 1
    page.tap('#home')
    page.wait_for_selector('.folder a')
    page.tap('.folder a')
    page.tap('.note .more')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.get_by_role('menuitem', name='Move to…').tap()
        page.get_by_role('menuitem', name='My library').tap()
    page.tap('#back')
    page.wait_for_selector('.folder a')
    assert page.get_by_text('New board', exact=True).is_visible()
    # Delete asks first. Cancel keeps the drawing.
    board = page.locator('.note', has_text='New board')
    dialog = page.get_by_role('alertdialog', name='Delete “New board”?')
    for answer in ('Cancel', 'Delete'):
        board.locator('.more').tap()
        page.get_by_role('menuitem', name='Delete').tap()
        dialog.get_by_role('button', name=answer).tap()
        dialog.wait_for(state='detached')
        board.wait_for(state='visible' if answer == 'Cancel' else 'detached')
    # A right-click opens the menu at the pointer, not at the card's button.
    desktop = browser.new_page(base_url=url, viewport=dict(width=1280, height=720))
    desktop.goto('/')
    card = desktop.locator('.note a').first.bounding_box()
    x, y = card['x'] + 40, card['y'] + 90
    desktop.mouse.move(x, y)
    desktop.mouse.down(button='right')
    menu = desktop.get_by_role('menu').bounding_box()
    assert abs(menu['x'] - x) < 8 and abs(menu['y'] - y) < 8, menu
    # It stays open after the button is released, and a slip onto an item doesn't choose it.
    desktop.mouse.move(x + 14, y + 14)
    desktop.mouse.up(button='right')
    desktop.wait_for_timeout(200)
    assert desktop.get_by_role('menu').is_visible() and not desktop.get_by_role('dialog').count()
    desktop.get_by_role('menuitem', name='Rename').click()
    desktop.get_by_role('dialog').wait_for()
    desktop.close()
    page.close()


def exercise(browser, url):
    errors = []
    context = browser.new_context(base_url=url)
    context.on('weberror', lambda event: errors.append(str(event.error)))
    api = context.request
    headers = {'X-Concepts-Action': '1', 'X-Filename': 'Test.concepts'}

    def upload(x):
        response = api.post('/api/notes', headers=headers, data=drawing(x))
        assert response.status == 201, response.text()
        return response.json()['url']

    note = upload(10)
    pages = [context.new_page(), context.new_page()]
    for page in pages:
        page.set_default_timeout(8000)
        page.on('pageerror', lambda error: print(error.stack))
        page.goto(note)
        page.wait_for_selector('#c.ready')
        assert page.evaluate('window.__viewer.instanceCount() > 0')
        for panel in ['bSections', 'bFocus', 'bTime']:
            page.click('#' + panel)
            page.click('#' + panel)
        page.click('#pick')
        page.click('[data-tool=pen]')
    a, b = pages
    for page in pages:
        page.evaluate('window.originalViewer = window.__viewer')
    # Keep B's pen down across A's save. A sees ink before B sends any PUT.
    b.mouse.move(350, 300)
    b.mouse.down()
    b.mouse.move(520, 380, steps=8)
    a.wait_for_function("() => document.querySelector('#over g polyline')?.points.length > 3")
    assert a.locator('#over g polyline').is_visible()
    assert a.evaluate('__viewer.state().ink') == 0
    assert api.get(note + 'edits.json').json() == {}
    with a.expect_response(lambda r: r.request.method == 'PUT') as response:
        pen(a, [(350 + 10 * k, 240 + 8 * k, 0.1 + 0.05 * k) for k in range(18)])
    assert response.value.ok
    b.wait_for_function("() => document.querySelector('#over g polyline')?.points.length > 3")
    assert b.evaluate('__viewer.state().ink') == 0
    with b.expect_response(lambda r: r.request.method == 'PUT') as response:
        b.mouse.up()
    assert response.value.json()['merged']
    for page in pages:
        page.wait_for_function(
            "() => window.__viewer?.state().ink === 2 && !document.querySelector('#over g polyline')"
        )
        assert page.evaluate('window.originalViewer === window.__viewer')
    # Receiving a peer's stroke must leave local undo targeting our own stroke.
    with a.expect_response(lambda r: r.request.method == 'PUT'):
        a.keyboard.press('Control+z')
    b.wait_for_function('() => window.__viewer?.state().ink === 1')
    assert 'q' not in api.get(note + 'edits.json').json()['ink'][0]
    with a.expect_response(lambda r: r.request.method == 'PUT'):
        a.keyboard.press('Control+Shift+z')
    b.wait_for_function('() => window.__viewer?.state().ink === 2')
    ink = api.get(note + 'edits.json').json()['ink']
    assert len(ink) == 2
    # Only the pen varies in width. Constant widths need no pressure array.
    widths = [i['q'] for i in ink if 'q' in i]
    assert len(widths) == 1 and 15 < widths[0][-1] - widths[0][0] <= 26, widths
    pages[0].reload()
    pages[0].wait_for_selector('#c.ready')
    assert pages[0].evaluate('window.__viewer.state().ink') == 2
    # Restore a suspended viewer after a newer client saved an unfamiliar field.
    a.evaluate("dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}))")
    state = api.get(note + 'edits.json').json()
    meta = api.get(note + 'notes.json').json()
    extra = dict(id='extra', p=[1, 2, 3, 4], w=1, c=0xFF000000, layer='pencil', custom={'n': 7})
    state['ink'].append(extra)
    response = api.put(
        '/api/notes/' + meta['id'] + '/edits',
        data=state,
        headers={
            'X-Concepts-Action': '1',
            'X-Edits-Rev': str(state['rev']),
            'X-Concepts-Drawing': meta.get('generation', meta['fingerprint']),
        },
    )
    assert response.ok
    a.evaluate("window.keep = window.__viewer; dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))")
    a.wait_for_function('() => window.__viewer?.state().ink === 3')
    assert a.evaluate("window.keep === window.__viewer && !sessionStorage.getItem('concepts-rejoin')"), 'A reloaded'
    a.keyboard.press('e')
    a.keyboard.press('p')
    with a.expect_response(lambda r: r.request.method == 'PUT'):
        a.mouse.click(350, 240)
    saved = api.get(note + 'edits.json').json()['ink']
    item = next(i for i in saved if i['id'] == 'extra')
    assert item['layer'] == 'pencil' and item['custom'] == {'n': 7}
    assert upload(20) == note
    assert api.get(note + 'edits.json').json() == {}
    page = pages[0]
    page.goto('/')
    page.wait_for_selector('#list a')
    assert not page.locator('[href="/palette.png"]').count()
    page.click('[href="/archive/"]')
    page.click('#list a')
    page.wait_for_selector('#c.ready')
    assert page.evaluate('window.__viewer.state().ink') == 4
    page.keyboard.press('e')
    assert not page.is_visible('#pick') and not page.is_visible('#edit')
    tablet = browser.new_page(base_url=url, viewport=dict(width=1316, height=682), device_scale_factor=1.75)
    curves = [pressure_curve(tablet, note, api, mode) for mode in ('debug', 'raw', 'predict')]
    assert curves[0] == curves[1] == curves[2] == pressure_curve(tablet, note, api)
    tablet.close()
    raw_points = tablet_input(page, note, api, 'raw')
    assert tablet_input(page, note, api, 'debug') == raw_points
    shortcuts_dialog(page, note)
    stroke_handoff(page, upload(10), api)
    writing_tools(page, upload(10), api)
    editing_gestures(page, upload(14), api)
    narrow_strip(browser, url, upload(10))
    response = api.post('/api/notes', headers=headers, data=drawing(layered=True))
    assert response.status == 201
    imported_layers(page, response.json()['url'])
    replay_cut(page, upload(11), api)
    erase_frames(page, upload(12), api)
    remote_edits(browser, url, upload(13), api)
    gallery(browser, url)
    assert not errors, errors
    print(
        'Browser passed: two editors, remote edits in place, following, replacement, archive, '
        'tablet input, eraser undo and the shortcuts dialog.'
    )


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    os.environ.update(DATA_DIR=tmp, SHOW_PALETTE='0')
    import server
    from test_viewer import drawing

    server.initialize()
    with server.running() as url:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'), args=['--enable-unsafe-swiftshader'])
        try:
            exercise(browser, url)
        finally:
            browser.close()
