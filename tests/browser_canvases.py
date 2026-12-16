"""Blank drawings, paper patterns and placed PDF pages in a real browser, against the server in its own process."""

import io
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pdf_fixtures import COLORS, make_pdf  # noqa: E402
from test_viewer import drawing  # noqa: E402

APP = Path(__file__).resolve().parent.parent / 'app'
A4, LETTER_LANDSCAPE = (595, 842), (792, 612)


def start_server(data):
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    env = dict(os.environ, DATA_DIR=data, PORT=str(port), SHOW_PALETTE='0', PYTHONPATH=str(APP))
    server = subprocess.Popen([sys.executable, str(APP / 'server.py')], env=env, stdout=subprocess.DEVNULL)
    url = f'http://127.0.0.1:{port}'
    for _ in range(100):
        try:
            urllib.request.urlopen(url + '/healthz', timeout=1)
            return server, url
        except OSError:
            time.sleep(0.1)
    server.kill()
    raise RuntimeError('The server didn’t start.')


def pen(page, points):
    """A pen stroke with pressure, through CDP, as a stylus sends it."""
    cdp = page.context.new_cdp_session(page)

    def send(kind, x, y, force, buttons=1):
        cdp.send(
            'Input.dispatchMouseEvent',
            dict(type=kind, x=x, y=y, button='left', buttons=buttons, clickCount=1, pointerType='pen', force=force),
        )

    send('mousePressed', *points[0], 0.5)
    for x, y in points[1:]:
        send('mouseMoved', x, y, 0.5)
    send('mouseReleased', *points[-1], 0, 0)
    cdp.detach()


def shot(page):
    return Image.open(io.BytesIO(page.screenshot())).convert('RGB')


def darkest(img, x, y, r=2):
    """The darkest pixel within r of (x, y), as a sum of channels."""
    return min(sum(img.getpixel((i, j))) for i in range(x - r, x + r + 1) for j in range(y - r, y + r + 1))


def opened(page):
    page.wait_for_selector('#c.ready')
    page.wait_for_function(
        '() => window.__viewer && window.__viewer.loaded + window.__viewer.failed === window.__viewer.images'
    )


def view(page):
    return page.evaluate('window.__viewer.view')


def edits(api, note):
    return api.get(note + 'edits.json').json()


def lines_at(page, spacing, z):
    """Brightness at a vertical line, a horizontal line and between lines, with canvas (0, 0) at the screen centre."""
    page.evaluate(f'window.__viewer.jump(0, 0, {z})')
    page.wait_for_timeout(50)
    v = view(page)
    cx, cy, step = round(v['W'] / 2), round(v['H'] / 2), round(spacing * z / 2)
    img = shot(page)
    return dict(
        vertical=darkest(img, cx, cy + step),
        horizontal=darkest(img, cx + step, cy),
        between=darkest(img, cx + step, cy + step, 0),
    )


def set_slider(page, selector, value):
    """React listens for input events, which Playwright's fill doesn't send for a range."""
    page.locator(selector).evaluate(
        """(el, v) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        value,
    )


def open_menu_row(page, row):
    page.click('#bMore')
    page.click(row)


def choose_paper(page, kind, spacing=None):
    open_menu_row(page, '#mPaper')
    dialog = page.get_by_role('dialog', name='Paper')
    dialog.wait_for()
    with page.expect_response(lambda r: r.request.method == 'PUT') as response:
        dialog.get_by_role('radio', name=kind).click()
        if spacing is not None:
            set_slider(page, '[role=dialog] input[type=range]', spacing)
    assert response.value.ok
    dialog.get_by_role('button', name='Close').click()
    dialog.wait_for(state='detached')


def blank_from_home(page, url, title):
    page.goto(url + '/')
    before = page.request.get('/api/notes').json()
    page.click('#newDrawing')
    name = page.get_by_label('Drawing name')
    name.fill('Discard this')
    name.press('Escape')
    name.wait_for(state='hidden')
    assert page.request.get('/api/notes').json() == before
    page.click('#newDrawing')
    name.fill(title)
    name.press('Enter')
    page.wait_for_url('**/n/*/')
    opened(page)
    assert page.locator('#name').text_content() == title
    return page.url


def here(page, spacing):
    """Brightness on the vertical grid line nearest the screen centre and 10 pixels beside it, without moving."""
    v = view(page)
    sx = lambda x: (x - v['cx']) * v['z'] + v['W'] / 2  # noqa: E731
    sy = lambda y: (y - v['cy']) * v['z'] + v['H'] / 2  # noqa: E731
    x = round(sx(round(v['cx'] / spacing) * spacing))
    y = round(v['H'] / 2)
    if abs(sy(round(v['cy'] / spacing) * spacing) - y) < 6:
        y += 12  # clear of the horizontal line
    img = shot(page)
    return dict(line=darkest(img, x, y), beside=darkest(img, x + 10, y, 0), step=spacing * v['z'])


def zoom_with_keys(page, key):
    """Press a zoom key until the zoom stops changing, as a reader would, so the view's limits apply."""
    last = None
    while page.locator('#pct').text_content() != last:
        last = page.locator('#pct').text_content()
        page.locator('#c').press(key)
        page.wait_for_timeout(450)
    return view(page)['z']


def zoom_extremes(page):
    """At the furthest and nearest zoom a reader can reach, with the smallest and largest spacing."""
    page.evaluate('window.__viewer.jump(105, 148, 2)')
    choose_paper(page, 'Squared', 30)
    far = zoom_with_keys(page, '-')
    wide = here(page, 30)
    assert wide['step'] > 12 and wide['beside'] - wide['line'] > 20, (far, wide)
    choose_paper(page, 'Squared', 2)
    dense = here(page, 2)
    assert dense['step'] < 5 and abs(dense['beside'] - dense['line']) < 8, (far, dense)
    near = zoom_with_keys(page, '+')
    assert near == 40, near
    fine = here(page, 2)
    assert fine['beside'] - fine['line'] > 30, fine
    # Far from the origin the lines still land where canvas maths puts them, one pixel wide and not shaking.
    choose_paper(page, 'Squared', 30)
    page.evaluate('window.__viewer.jump(123456.7, -98765.4, 40)')
    page.wait_for_timeout(50)
    remote = here(page, 30)
    assert remote['beside'] - remote['line'] > 30, remote


def empty_panels(page):
    """Sections, colours, the time machine, the minimap and the shortcuts on a drawing with no strokes."""
    for button in ('#bSections', '#bFocus', '#bTime'):
        page.click(button)
        page.click(button)
    page.click('#bTime')
    page.locator('#c').press('k')
    page.wait_for_timeout(200)
    page.locator('#c').press('k')
    page.click('#bTime')
    for key in ('n', 'n', '?'):
        page.locator('#c').press(key)
    page.get_by_role('dialog', name='Keyboard shortcuts').wait_for()
    page.keyboard.press('Escape')
    page.get_by_role('dialog', name='Keyboard shortcuts').wait_for(state='detached')


def paper_patterns(page, api, note):
    """Square, ruled and dotted paper follow the canvas through zoom, fade when dense, and survive a reload."""
    assert page.evaluate('window.__viewer.instanceCount()') == 0
    plain = lines_at(page, 10, 4)
    assert abs(plain['vertical'] - plain['between']) < 6, plain
    choose_paper(page, 'Squared', 10)
    assert edits(api, note)['paper'] == {'kind': 'square', 'spacing': 10}
    for z in (4, 1.5):
        seen = lines_at(page, 10, z)
        assert seen['between'] - seen['vertical'] > 30 and seen['between'] - seen['horizontal'] > 30, (z, seen)
    zoom_extremes(page)
    choose_paper(page, 'Squared', 10)
    page.reload()
    opened(page)
    after = lines_at(page, 10, 4)
    assert after['between'] - after['vertical'] > 30, after
    choose_paper(page, 'Ruled')
    ruled = lines_at(page, 10, 4)
    assert ruled['between'] - ruled['horizontal'] > 30 and abs(ruled['between'] - ruled['vertical']) < 6, ruled
    choose_paper(page, 'Dotted', 5)
    dots = lines_at(page, 5, 8)
    v = view(page)
    img = shot(page)
    assert darkest(img, round(v['W'] / 2), round(v['H'] / 2)) < dots['between'] - 30, dots
    assert abs(dots['vertical'] - dots['between']) < 6, dots
    page.keyboard.press('d')
    dark = lines_at(page, 5, 8)
    img = shot(page)
    assert dark['between'] < 200, dark
    # On dark paper the dots are lighter than the paper.
    cx, cy = round(v['W'] / 2), round(v['H'] / 2)
    brightest = max(sum(img.getpixel((i, j))) for i in range(cx - 2, cx + 3) for j in range(cy - 2, cy + 3))
    assert brightest > dark['between'] + 30, (brightest, dark)
    page.keyboard.press('d')


def handwriting_keeps_paper(page, api, note):
    page.evaluate('window.__viewer.jump(100, 140, 2)')
    page.click('#pick')
    page.click('[data-tool=pen]')
    with page.expect_response(lambda r: r.request.method == 'PUT') as response:
        pen(page, [(500 + 12 * k, 300 + 4 * k) for k in range(12)])
    assert response.value.ok
    stored = edits(api, note)
    assert len(stored['ink']) == 1 and stored['paper']['kind'] == 'dotted'
    page.click('#done')
    page.reload()
    opened(page)
    assert page.evaluate('window.__viewer.state().ink') == 1
    assert page.evaluate('window.__viewer.edits().paper.kind') == 'dotted'


def other_tab_follows(browser, url, note, api):
    """A paper change reaches another open tab in place, without reloading it."""
    context = browser.new_context(base_url=url)
    a, b = context.new_page(), context.new_page()
    for page in a, b:
        page.goto(note)
        opened(page)
    b.evaluate('window.originalViewer = window.__viewer')
    # B's paper dialog is open while A changes the paper. It follows, so B's next change starts from A's.
    open_menu_row(b, '#mPaper')
    dialog = b.get_by_role('dialog', name='Paper')
    dialog.wait_for()
    choose_paper(a, 'Squared', 8)
    b.wait_for_function("() => window.__viewer.edits().paper?.kind === 'square'")
    assert b.evaluate('window.originalViewer === window.__viewer')
    assert dialog.get_by_role('radio', name='Squared').get_attribute('aria-checked') == 'true'
    with b.expect_response(lambda r: r.request.method == 'PUT'):
        set_slider(b, '[role=dialog] input[type=range]', 12)
    assert edits(api, note)['paper'] == {'kind': 'square', 'spacing': 12}
    dialog.get_by_role('button', name='Close').click()
    seen = lines_at(b, 12, 4)
    assert seen['between'] - seen['vertical'] > 30, seen
    context.close()


def place_pdf(page, api, note, path):
    """Pick two of three mixed-size pages, one of them rotated, and place them with room between."""
    meta = api.get(note + 'notes.json').json()
    images = len(meta['images'])
    open_menu_row(page, '#mPdf')
    dialog = page.get_by_role('dialog', name='Place PDF pages')
    dialog.wait_for()
    dialog.locator('input[type=file]').set_input_files(path)
    dialog.get_by_role('button', name='Page 3').wait_for()
    assert dialog.locator('img').count() == 3
    dialog.get_by_role('button', name='Page 2').click()
    assert dialog.get_by_role('button', name='Page 2').get_attribute('aria-pressed') == 'false'
    set_slider(page, '[role=dialog] input[type=range]', 1)
    # Camera hash updates count as navigation while the PDF upload is still in flight.
    with page.expect_event('load'):
        dialog.get_by_role('button', name='Place 2 pages').click()
    opened(page)
    meta = api.get(note + 'notes.json').json()
    first, second = meta['images'][images:]
    assert [first['page'], second['page']] == [0, 2]
    top0, bottom0 = first['quad'][0][1], first['quad'][2][1]
    assert round(second['quad'][0][1] - bottom0) == round(bottom0 - top0), 'a gap of one page height'
    width = second['quad'][1][0] - second['quad'][0][0]
    assert round(width) == 297, 'the rotated page lies sideways'
    assert page.evaluate('window.__viewer.images') == images + 2
    assert page.evaluate('window.__viewer.failed') == 0
    return first, second


def page_colours(page, quad, index):
    """The page shows its own colour, with the corner marker at its top left."""
    x0, y0 = quad[0]
    x1, y1 = quad[2]
    page.evaluate(f'window.__viewer.jump({(x0 + x1) / 2}, {(y0 + y1) / 2}, {500 / (y1 - y0)})')
    page.wait_for_timeout(50)
    v = view(page)
    img = shot(page)

    def at(fx, fy):
        sx = ((x0 + (x1 - x0) * fx) - v['cx']) * v['z'] + v['W'] / 2
        sy = ((y0 + (y1 - y0) * fy) - v['cy']) * v['z'] + v['H'] / 2
        return img.getpixel((round(sx), round(sy)))

    body = at(0.75, 0.75)
    assert all(abs(a - b) < 40 for a, b in zip(body, COLORS[index], strict=True)), (index, body)
    assert sum(at(0.05, 0.05)) < 90, at(0.05, 0.05)
    return body


def offline_paper(page, api, note):
    """Keep placed pages and a paper change through an offline reload, then sync the change."""
    page.context.set_offline(True)
    open_menu_row(page, '#mPaper')
    dialog = page.get_by_role('dialog', name='Paper')
    dialog.get_by_role('radio', name='Ruled').click()
    dialog.get_by_role('button', name='Close').click()
    page.locator('#toast').filter(has_text='kept on this device').wait_for()
    page.reload()
    opened(page)
    assert page.evaluate('window.__viewer.loaded') == 2
    assert page.evaluate('window.__viewer.edits().paper.kind') == 'ruled'
    with page.expect_response(lambda r: r.request.method == 'PUT') as response:
        page.context.set_offline(False)
    assert response.value.ok
    stored = edits(api, note)
    assert stored['paper']['kind'] == 'ruled' and len(stored['ink']) == 1


def narrow(browser, url, note):
    """On a phone-sized screen the dialogs fit, and a stylus still writes on the paper."""
    context = browser.new_context(base_url=url, viewport=dict(width=390, height=760), device_scale_factor=2)
    page = context.new_page()
    page.goto(note)
    opened(page)
    for row, name in (('#mPaper', 'Paper'), ('#mPdf', 'Place PDF pages')):
        open_menu_row(page, row)
        box = page.get_by_role('dialog', name=name).bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= 390 and box['y'] + box['height'] <= 760, (name, box)
        page.keyboard.press('Escape')
        page.get_by_role('dialog', name=name).wait_for(state='detached')
    ink = page.evaluate('window.__viewer.state().ink')
    page.click('#pick')
    page.click('[data-tool=pen]')
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        pen(page, [(120 + 10 * k, 380 + 3 * k) for k in range(10)])
    assert page.evaluate('window.__viewer.state().ink') == ink + 1
    page.reload()
    opened(page)
    assert page.evaluate('window.__viewer.state().ink') == ink + 1
    context.close()


def imported(page, api, url, tmp):
    """An uploaded note takes a paper, keeps its strokes, and offers no PDF placement."""
    response = api.post(
        '/api/notes', headers={'X-Concepts-Action': '1', 'X-Filename': 'Imported.concepts'}, data=drawing(10)
    )
    assert response.status == 201
    note = url + response.json()['url']
    page.goto(note)
    opened(page)
    count = page.evaluate('window.__viewer.instanceCount()')
    assert count > 0
    page.click('#bMore')
    assert page.locator('#mPaper').is_visible() and not page.locator('#mPdf').is_visible()
    page.click('#bMore')
    choose_paper(page, 'Squared', 6)
    page.reload()
    opened(page)
    assert page.evaluate('window.__viewer.instanceCount()') == count
    assert page.evaluate('window.__viewer.edits().paper') == {'kind': 'square', 'spacing': 6}
    # The same file uploaded again keeps its edits, paper included.
    again = api.post(
        '/api/notes', headers={'X-Concepts-Action': '1', 'X-Filename': 'Imported.concepts'}, data=drawing(10)
    )
    assert again.json()['url'] in note
    assert edits(api, note)['paper'] == {'kind': 'square', 'spacing': 6}


def exercise(browser, url, tmp):
    errors = []
    context = browser.new_context(base_url=url)
    context.on('weberror', lambda event: errors.append(str(event.error)))
    api = context.request
    page = context.new_page()
    page.set_default_timeout(10000)
    note = blank_from_home(page, url, 'Seminar notes')
    assert api.get(note + 'edits.json').json() == {}
    empty_panels(page)
    paper_patterns(page, api, note)
    handwriting_keeps_paper(page, api, note)
    other_tab_follows(browser, url, note, api)
    pdf = Path(tmp) / 'mixed.pdf'
    pdf.write_bytes(make_pdf([A4, LETTER_LANDSCAPE, A4], rotations=[0, 0, 90]))
    first, second = place_pdf(page, api, note, str(pdf))
    page_colours(page, first['quad'], 0)
    page.reload()
    opened(page)
    page_colours(page, first['quad'], 0)
    empty_panels(page)
    # Turned a quarter clockwise, page 3's marker sits at the top right of the sideways page.
    x0, y0 = second['quad'][0]
    x1, y1 = second['quad'][2]
    page.evaluate(f'window.__viewer.jump({(x0 + x1) / 2}, {(y0 + y1) / 2}, {500 / (x1 - x0)})')
    page.wait_for_timeout(50)
    v, img = view(page), shot(page)
    corner = img.getpixel(
        (round((x1 - 5 - v['cx']) * v['z'] + v['W'] / 2), round((y0 + 5 - v['cy']) * v['z'] + v['H'] / 2))
    )
    assert sum(corner) < 90, corner
    # Handwriting from before the pages is still there, and the paper still shows around them.
    assert page.evaluate('window.__viewer.state().ink') == 1
    assert page.evaluate('window.__viewer.edits().paper.kind') == 'square'
    offline_paper(page, api, note)
    # Pages with no handwriting at all.
    made = api.post('/api/notes/blank', headers={'X-Concepts-Action': '1'}, data={'title': 'Only pages'}).json()
    placed = api.post(
        f'/api/notes/{made["id"]}/pdf?pages=0,1&gap=50&x=0&y=0',
        headers={'X-Concepts-Action': '1'},
        data=pdf.read_bytes(),
    )
    assert placed.ok, placed.text()
    page.goto(made['url'])
    opened(page)
    assert page.evaluate('window.__viewer.instanceCount()') == 0 and page.evaluate('window.__viewer.loaded') == 2
    empty_panels(page)
    narrow(browser, url, note)
    imported(page, api, url, tmp)
    assert not errors, errors
    print('Canvas browser test passed: blank drawings, paper through zoom and reload, PDF pages, narrow screens.')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        data = Path(tmp) / 'data'
        data.mkdir()
        server, url = start_server(str(data))
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'), args=['--enable-unsafe-swiftshader'])
        try:
            exercise(browser, url, tmp)
        finally:
            browser.close()
            server.terminate()
            server.wait()
