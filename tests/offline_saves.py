"""Offline scenarios for saving: the outbox, sending it on reconnect, recovery on load and other editors."""

from offline_harness import (
    CACHE,
    LIVE,
    controlled,
    draw,
    edit,
    hang_read,
    ink,
    kept_strokes,
    outbox,
    silent,
    stroke,
    wait_js,
    wait_until,
)


def remote_while_offline(device, server):
    """Another editor saves while this device is offline. Both survive, and this tab updates in place."""
    note = server.upload('Remote')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        draw(page, 200)
    page.evaluate('window.keep = window.__viewer')
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [2], 'the offline stroke kept')
    state = server.edits(note)
    rev = state.pop('rev')
    server.put(note, dict(state, ink=state['ink'] + [stroke('theirs', 900)]), rev)
    device.offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: len(server.edits(note)['ink']) == 3, 'the merge on the server')
    page.wait_for_function('() => window.__viewer.state().ink === 3')
    assert page.evaluate('window.keep === window.__viewer'), 'the tab reloaded'
    page.close()


def history_expired(device, server):
    """Offline for longer than the server keeps history: the edits merge on this device after a reload. The second
    stroke waits behind the first, unanswered save, and goes out with it."""
    note = server.upload('Expired')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    wait_until(lambda: outbox(page)[0]['attempt'] is not None, 'the failed save kept')
    draw(page, 360)
    wait_until(lambda: kept_strokes(page) == [2], 'the newer stroke kept as a draft')
    state, rev = {'ink': []}, 0
    for k in range(55):  # more than edits.KEEP_REVISIONS
        state['ink'].append(stroke(f'r{k}', 600 + k))
        rev = server.put(note, state, rev)['rev']
    device.offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: len(server.edits(note)['ink']) == 57, 'the device-side merge')
    page.wait_for_selector('#c.ready')
    page.wait_for_function('() => window.__viewer?.state().ink === 57')
    wait_until(lambda: outbox(page) == [], 'the outbox to empty')
    page.close()


def lost_answer(device, server):
    """A save reaches the server but its answer is lost, then the stroke is undone. The stroke stays gone."""
    note = server.upload('Lost')
    page = device.page(note)
    edit(page)
    blocked = {'first': True}

    def lose(route):
        if blocked['first']:
            blocked['first'] = False
            route.fetch()  # the server applies it
        route.abort()

    page.route('**/api/notes/*/edits', lose)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the first save to land', page=page)
    page.keyboard.press('Control+z')
    wait_until(lambda: kept_strokes(page) == [0], 'the undo kept behind the unanswered save')
    page.unroute('**/api/notes/*/edits')
    with page.expect_response(lambda r: r.request.method == 'PUT' and r.ok, timeout=20000):
        page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: server.edits(note).get('ink') == [] and outbox(page) == [], 'the undo to be saved')
    assert server.edits(note)['rev'] == 2, 'the resent save was applied twice'
    page.close()


def crash_mid_save(device, server):
    """The tab dies while a save hangs, with a newer stroke not yet sent. Reopening sends both, once."""
    note = server.upload('Crash')
    page = device.page(note)
    edit(page)

    def hang(route):
        route.fetch()  # applied, but the answer never arrives

    page.route('**/api/notes/*/edits', hang)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the first save to land', page=page)
    draw(page, 360)
    wait_until(lambda: kept_strokes(page) == [2], 'the second stroke kept while the save hangs')
    with page.expect_event('crash'):
        device.kill_tabs()
    page = device.page(note)
    wait_until(lambda: len(server.edits(note)['ink']) == 2, 'the reopened page to send the kept work')
    page.wait_for_function('() => window.__viewer.state().ink === 2')
    assert server.edits(note)['rev'] == 2
    wait_until(lambda: outbox(page) == [], 'the outbox to empty')
    page.close()


def two_tabs(device, server):
    """Two tabs write offline and both close. Neither overwrites the other."""
    note = server.upload('Tabs')
    first = device.page(note)
    controlled(first, note)
    device.offline(True)
    second = device.page(note)
    for page, y in ((first, 250), (second, 400)):
        edit(page)
        draw(page, y)
    wait_until(lambda: sorted(kept_strokes(first)) == [1, 1], 'two separate records')
    device.reopen(offline=False)
    page = device.page(note)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 2, 'both tabs’ strokes')
    page.wait_for_function('() => window.__viewer.state().ink === 2')
    page.close()


def server_restart(device, server):
    """The server goes away mid-session and comes back on the same address: saves resume by themselves."""
    note = server.upload('Restart')
    page = device.page(note)
    edit(page)
    server.stop()
    draw(page, 300)
    page.wait_for_function("() => document.getElementById('toast').textContent.includes('Offline')")
    server.start()
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the save after the restart', 40)
    page.wait_for_function("() => document.getElementById('toast').textContent.includes('Back online')")
    page.close()


def replaced_while_offline(device, server):
    """The drawing is uploaded again with changes while strokes wait offline. The reader can carry them over."""
    note = server.upload('Replaced')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    assert server.upload('Replaced', x=40) == note
    device.offline(False)
    page = device.page(note)
    dialog = page.get_by_role('dialog')
    dialog.wait_for()
    assert '1 new stroke' in dialog.inner_text()
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        dialog.get_by_role('button', name='Add my strokes here').click()
    assert len(server.edits(note)['ink']) == 1
    wait_until(lambda: outbox(page) == [], 'the outbox to empty')
    page.reload()
    page.wait_for_selector('#c.ready')
    assert not page.get_by_role('dialog').count()
    page.close()


def drained_from_list(device, server):
    """The notes list sends what a tab closed offline left. Reopening the note offline afterwards shows it."""
    note = server.upload('Drained')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    home = device.page('/')
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the notes list to send the stroke', page=home)
    wait_until(lambda: outbox(home) == [], 'the outbox to empty', page=home)
    device.offline(True)
    home.goto(note)
    home.wait_for_selector('#c.ready')
    assert ink(home) == 1, 'the offline copy shows the sent stroke'
    device.offline(False)
    home.close()


def list_read_hangs(device, server):
    """The notes list sends a closed tab's stroke, then reading the server's edits back never returns. The drain gives
    up on the read, so the record is not held forever."""
    note = server.upload('ListRead')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    hang_read(device, 1)
    home = device.page('/')
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the notes list to send the stroke', page=home)
    wait_until(lambda: outbox(home) == [], 'the drain to give up on the read', seconds=30, page=home)
    assert home.evaluate('window.__reads') == 1
    home.close()


def list_retries(device, server):
    """The notes list keeps trying to send kept work while the server is away. The device stays online, so no
    online event tells it the server is back."""
    note = server.upload('Retry')
    page = device.page('/')
    page.goto(note)
    page.wait_for_selector('#c.ready')
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    server.stop()
    try:
        home = device.page('/')
    finally:
        server.start()
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the list to send the stroke', 20, page=home)
    home.close()


def hanging_recovery(device, server):
    """A closed tab left a stroke, and the network now takes requests without answering. The note opens with the
    stroke, and the device keeps it."""
    note = server.upload('Hung')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    device.context.route('**/*', lambda route: None)  # never answered
    try:
        page = device.page(note)
        assert ink(page) == 1, 'the kept stroke is missing'
        assert kept_strokes(page) == [1]
    finally:
        device.context.unroute_all(behavior='ignoreErrors')
    page.close()


def recovery_refetch_hangs(device, server):
    """A closed tab's stroke goes out on reopening, then the server stops answering before the page reads its edits
    back. The note still opens, with the stroke, from the copy the send refreshed."""
    note = server.upload('Refetch')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    # The first read refreshes the copy after sending. The second, the page's own, never returns.
    hang_read(device, 2)
    page = device.page(note)
    assert page.evaluate('window.__reads') == 2
    assert ink(page) == 1, 'the sent stroke is missing'
    assert outbox(page) == []
    assert len(server.edits(note)['ink']) == 1
    page.close()


def recovery_read_hangs(device, server):
    """Reopening sends a closed tab's stroke, then reading the server's edits for the copy never returns. The page
    stops waiting after 4 seconds and opens with the stroke, from the copy the send refreshed."""
    note = server.upload('CopyAfterHang')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    hang_read(device, 1)
    # The live connection says nothing, so it can't bring the stroke either.
    device.context.route_web_socket(LIVE, silent)
    page = device.page(note)
    assert ink(page) == 1, 'the sent stroke is missing'
    assert page.evaluate('window.__reads') == 1
    assert outbox(page) == []
    assert len(server.edits(note)['ink']) == 1
    page.close()


def merged_copy(device, server):
    """A save the server merges with another editor's. Once it is off the device, the copy has the merged result, so
    the note reopens offline with both."""
    device.context.route_web_socket(LIVE, silent)  # this tab doesn't hear of the other editor
    note = server.upload('Merged')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    with page.expect_response(lambda r: r.request.method == 'PUT'):
        draw(page, 200)
    state = server.edits(note)
    rev = state.pop('rev')
    server.put(note, dict(state, ink=state['ink'] + [stroke('theirs', 900)]), rev)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note)['ink']) == 3 and outbox(page) == [], 'the merged save', page=page)
    kept = f"() => caches.open('{CACHE}').then(c => c.match('{note}edits.json')).then(r => r.json())"
    assert len(page.evaluate(kept)['ink']) == 3, 'the copy lacks the merged result'
    device.offline(True)
    page.reload()
    page.wait_for_selector('#c.ready')
    assert ink(page) == 3
    device.offline(False)
    page.close()


def refetch_other_drawing(device, server):
    """Reopening sends a closed tab's stroke, and the edits read back belong to another drawing. The page keeps its
    own drawing's edits, from the copy the send refreshed."""
    note = server.upload('Other')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    # The first read after sending refreshes the copy. The page's own read gets another drawing's edits.
    device.context.add_init_script("""(() => {
      const fetch = window.fetch;
      window.__reads = 0;
      window.fetch = function (url, init) {
        if (init?.cache !== 'no-store' || !String(url).endsWith('edits.json') || ++window.__reads !== 2)
          return fetch.apply(this, arguments);
        const headers = { 'Content-Type': 'application/json', 'X-Concepts-Drawing': 'another' };
        return Promise.resolve(new Response('{"rev":9,"ink":[]}', { headers }));
      };
    })()""")
    device.context.route_web_socket(LIVE, silent)
    page = device.page(note)
    assert page.evaluate('window.__reads') == 2
    assert ink(page) == 1, "the other drawing's edits replaced this one's"
    page.close()


def ack_after_replace(device, server):
    """A save of the old drawing is answered after another tab loaded the drawing that replaced it. The copy keeps
    the new drawing's edits, so the note still opens offline."""
    note = server.upload('AckLate')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    held = []
    page.route('**/api/notes/*/edits', lambda route: held.append((route, route.fetch())))  # applied, answer held
    draw(page, 300)
    wait_until(lambda: held, 'the save to land', page=page)
    assert server.upload('AckLate', x=40) == note
    meta = server.call('GET', note + 'notes.json')[0]
    generation = meta.get('generation', meta['fingerprint'])
    copy = f"""() => caches.open('{CACHE}').then(c => c.match('{note}edits.json'))
      .then(r => r?.headers.get('X-Concepts-Drawing') === '{generation}')"""
    fresh = device.page(note)
    wait_js(fresh, copy, "the new drawing's edits in the copy")
    route, response = held[0]
    route.fulfill(response=response)
    wait_until(lambda: outbox(page) == [], 'the answered save to clear', page=page)
    assert fresh.evaluate(copy), "the old drawing's edits replaced the new ones"
    page.close()
    device.offline(True)
    fresh.reload()
    fresh.wait_for_selector('#c.ready')
    device.offline(False)
    fresh.close()


def merged_orphan(device, server):
    """The notes list sends a closed tab's stroke, the server merges it with another editor's, and reading the result
    back never returns. The record stays until a later try reads it, so the copy ends up with both strokes."""
    note = server.upload('MergedOrphan')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    state = server.edits(note)
    rev = state.pop('rev', 0)
    server.put(note, dict(state, ink=state.get('ink', []) + [stroke('theirs', 900)]), rev)
    hang_read(device, 1)
    home = device.page('/')
    wait_until(lambda: len(server.edits(note)['ink']) == 2, 'the merged save', page=home)
    wait_until(lambda: outbox(home) == [], 'a later try to read the merged result', seconds=45, page=home)
    kept = f"() => caches.open('{CACHE}').then(c => c.match('{note}edits.json')).then(r => r.json())"
    assert len(home.evaluate(kept).get('ink', [])) == 2, 'the copy lacks the merged result'
    home.close()


def merged_then_moved_on(device, server):
    """A closed tab's save was merged by the server, the read of the result never returned, and other edits followed.
    Reopening while that read hangs again shows the server's edits, not the tab's own state from before the merge."""
    note = server.upload('MergedMovedOn')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    state = server.edits(note)
    rev = state.pop('rev', 0)
    server.put(note, dict(state, ink=state.get('ink', []) + [stroke('theirs', 900)]), rev)
    # Every page reads the server's edits once, the read that would refresh the copy, and it never returns.
    hang_read(device, 1)
    home = device.page('/')
    wait_until(lambda: len(server.edits(note)['ink']) == 2, 'the merged save', page=home)
    wait_until(lambda: [r['attempt'] for r in outbox(home)] == [None], 'the record waiting for its copy', page=home)
    home.close()
    state = server.edits(note)
    rev = state.pop('rev')
    server.put(note, dict(state, ink=state['ink'] + [stroke('later', 1000)]), rev)
    device.context.route_web_socket(LIVE, silent)
    page = device.page(note)
    assert ink(page) == 3, 'the page shows the record instead of the server edits'
    wait_until(lambda: outbox(page) == [], 'a later drain to finish the record', page=page)
    page.close()
