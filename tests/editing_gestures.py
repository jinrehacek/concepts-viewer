"""Selection edits in the browser: each one saves, undoes to the saved state before it and redoes to the same result.

tests/browser.py runs this against a fresh upload of the one-line fixture, drawing(14).
"""

BLACK = 0xFF000000


def rounded(value):
    """Redo multiplies the matrix again, so the last digits of a stored float may differ."""
    if isinstance(value, float):
        return round(value, 6)
    if isinstance(value, list):
        return [rounded(v) for v in value]
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    return value


def editing_gestures(page, note, api):
    page.goto(note)
    page.wait_for_selector('#c.ready')
    # The fixture's line runs from (14, -20) to (100, -120). Its midpoint goes in the middle of the 1280×720 viewport.
    page.evaluate('window.__viewer.jump(57, -70, 4)')
    page.click('#pick')
    page.click('[data-tool=select]')

    # The first save also stores the layer names, which no gesture here changes. Undoing a colour change stores the
    # stroke's own colour, opaque black in the fixture, where there was no entry before.
    def stored():
        state = api.get(note + 'edits.json').json()
        state['colors'] = {k: c for k, c in state.get('colors', {}).items() if c != BLACK}
        return {k: rounded(v) for k, v in state.items() if k not in ('rev', 'layers') and v not in ({}, [], None)}

    def saved(action):
        with page.expect_response(lambda r: r.request.method == 'PUT'):
            action()
        return stored()

    def select():
        page.mouse.click(640, 360)
        assert page.evaluate('window.__viewer.selected') == {'strokes': 1, 'images': 0}

    def round_trip(action, check):
        before = stored()
        after = saved(action)
        assert after != before, after
        assert check(after), after
        assert saved(lambda: page.click('#undo')) == before
        assert saved(lambda: page.click('#redo')) == after
        assert saved(lambda: page.click('#undo')) == before

    def drag(selector, dx, dy):
        page.wait_for_selector(selector)
        box = page.locator(selector).bounding_box()
        x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + dx, y + dy, steps=6)
        page.mouse.up()

    # A loop drawn around the line, starting well away from it, selects it.
    page.mouse.move(300, 100)
    page.mouse.down()
    for x, y in [(980, 100), (980, 640), (300, 640), (300, 110)]:
        page.mouse.move(x, y, steps=8)
    page.mouse.up()
    assert page.evaluate('window.__viewer.selected') == {'strokes': 1, 'images': 0}
    # The handles appear around the selection on the next frame.
    page.wait_for_selector('#hScale')
    page.wait_for_selector('#hTurn')

    # A pure move is stored as [dx, dy], anything else as a whole matrix.
    round_trip(lambda: page.keyboard.press('ArrowRight'), lambda s: s['strokes']['0'][0] > 0)
    select()
    round_trip(lambda: drag('#hScale', 80, 80), lambda s: len(s['strokes']['0']) == 6 and s['strokes']['0'][0] > 1.1)
    select()
    round_trip(lambda: drag('#hTurn', 160, 0), lambda s: abs(s['strokes']['0'][1]) > 0.1)
    select()
    round_trip(lambda: page.click('.swatch[data-c]:nth-child(2)'), lambda s: '0' in s['colors'])
    select()
    round_trip(lambda: page.keyboard.press('Control+d'), lambda s: len(s['ink']) == 1)
    select()
    round_trip(lambda: page.click('#dup'), lambda s: len(s['ink']) == 1)
    select()
    round_trip(lambda: page.click('#del'), lambda s: s['hidden'] == [0])
    select()
    round_trip(lambda: page.keyboard.press('Delete'), lambda s: s['hidden'] == [0])
    page.click('#done')
