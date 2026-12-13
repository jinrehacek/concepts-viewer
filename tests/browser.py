"""Exercise the real HTTP app and WebGL viewer against disposable data."""
import io
import os
from PIL import Image
import tempfile
import threading
from playwright.sync_api import sync_playwright


def pen(page, points):
    """Draw with a pressure-sensitive pen. Playwright's mouse has no pressure, so this goes through CDP."""
    cdp = page.context.new_cdp_session(page)
    send = lambda kind, x, y, force, buttons=1: cdp.send('Input.dispatchMouseEvent', dict(
        type=kind, x=x, y=y, button='left', buttons=buttons, clickCount=1, pointerType='pen', force=force))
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
                      clientX: x, clientY: y, pressure: 0, buttons, button: buttons === 32 ? 5 : 0};
        const event = new PointerEvent(type, init);
        if (bundle.length) event.getCoalescedEvents = () =>
          bundle.map(clientX => new PointerEvent(type, {...init, clientX}));
        canvas.dispatchEvent(event);
      };
      report('pointerdown', 320, 220, 32);
      report('pointerdown', 300, 180);
      report('pointerrawupdate', 320, 180);
      window.firstTip = document.querySelector('#over line').getAttribute('x2');
      report('pointerdown', 380, 240, 33);
      report('pointermove', 500, 180, 31, 1, [340, 380, 420, 460, 500]);
      report('pointerrawupdate', 540, 180);
      report('pointerup', 380, 240, 33, 0);
    }""")
    assert page.evaluate('window.firstTip') == ('320' if mode == 'raw' else None)
    assert float(page.locator('#over line').get_attribute('x2')) == (540 if mode == 'raw' else 500)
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
    page.wait_for_function("""() => !document.querySelector('#over line').hasAttribute('stroke') &&
        document.querySelector('#inkC').getContext('2d').getImageData(370, 180, 1, 1).data[3] === 0""")
    ink = api.get(note + 'edits.json').json()['ink']
    assert len(ink) == 1 and len(ink[0]['p']) == 12 and 'q' not in ink, ink
    if mode == 'raw':
        with page.expect_response(lambda r: r.request.method == 'PUT'):
            page.click('#undo')
        return ink[0]['p']
    saved_points = ink[0]['p']
    page.click('[data-tool=marker]')
    page.click('.swatch >> nth=1')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        pen(page, [(300, 260, .2), (500, 260, .9)])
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
    assert not api.get(note + 'edits.json').json()['ink']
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
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.keyboard.press('Control+z')
    assert len(api.get(note + 'edits.json').json()['ink']) == 3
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
          const end = +document.querySelector('#over line').getAttribute('x2');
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
        assert abs(tip - 348) < .001, tip
    ink = api.get(note + 'edits.json').json()['ink']
    assert len(ink) == 1 and len(ink[0]['p']) == 26 and len(set(ink[0]['q'])) > 5
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        page.click('#undo')
    return ink[0]['p'], ink[0]['q'], ink[0]['w']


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
        page.evaluate("window.originalViewer = window.__viewer")
    # Keep B's pen down across A's save. A sees ink before B sends any PUT.
    b.mouse.move(350, 300)
    b.mouse.down()
    b.mouse.move(520, 380, steps=8)
    a.wait_for_function("() => document.querySelector('#over polyline')?.points.length > 3")
    assert a.locator('#over polyline').is_visible()
    assert a.evaluate('__viewer.state().ink') == 0
    assert api.get(note + 'edits.json').json() == {}
    with a.expect_response(lambda r: r.request.method == 'PUT') as response:
        pen(a, [(350 + 10 * k, 240 + 8 * k, .1 + .05 * k) for k in range(18)])
    assert response.value.ok
    b.wait_for_function("() => document.querySelector('#over polyline')?.points.length > 3")
    assert b.evaluate('__viewer.state().ink') == 0
    with b.expect_response(lambda r: r.request.method == 'PUT') as response:
        b.mouse.up()
    assert response.value.json()['merged']
    for page in pages:
        page.wait_for_function("() => window.__viewer?.state().ink === 2 && !document.querySelector('#over polyline')")
        assert page.evaluate('window.originalViewer === window.__viewer')
    # Receiving a peer's stroke must leave local undo targeting our own stroke.
    with a.expect_response(lambda r: r.request.method == 'PUT'):
        a.keyboard.press('Control+z')
    b.wait_for_function("() => window.__viewer?.state().ink === 1")
    assert 'q' not in api.get(note + 'edits.json').json()['ink'][0]
    with a.expect_response(lambda r: r.request.method == 'PUT'):
        a.keyboard.press('Control+Shift+z')
    b.wait_for_function("() => window.__viewer?.state().ink === 2")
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
    extra = dict(id='extra', p=[1, 2, 3, 4], w=1, c=0xff000000, layer='pencil', custom={'n': 7})
    state['ink'].append(extra)
    response = api.put('/api/notes/' + meta['id'] + '/edits', data=state, headers={
        'X-Concepts-Action': '1', 'X-Edits-Rev': str(state['rev']),
        'X-Concepts-Drawing': meta.get('generation', meta['fingerprint'])})
    assert response.ok
    a.evaluate("dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))")
    a.wait_for_function("() => window.__viewer?.state().ink === 3")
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
    assert not errors, errors
    print('Browser passed: two editors, replacement, archive, tablet input and eraser undo.')


with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    os.environ.update(DATA_DIR=tmp, SHOW_PALETTE='0')
    import server
    from test_viewer import drawing
    server.initialize()
    server.Handler.log_message = lambda *args: None
    with server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'), args=['--enable-unsafe-swiftshader'])
        try:
            exercise(browser, 'http://127.0.0.1:%s' % http.server_port)
        finally:
            browser.close()
            http.shutdown()
