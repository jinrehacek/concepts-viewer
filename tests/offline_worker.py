"""Offline scenarios for the service worker: installing, the copy it keeps, and when it answers from it."""

import json
import re
import time
import urllib.request

from offline_harness import (
    CACHE,
    controlled,
    draw,
    edit,
    ink,
    kept_strokes,
    outbox,
    wait_js,
    wait_until,
)


def installable(device, server):
    page = device.page('/')
    cdp = device.context.new_cdp_session(page)
    page.wait_for_function('() => navigator.serviceWorker.controller !== null')
    assert cdp.send('Page.getInstallabilityErrors')['installabilityErrors'] == []
    with urllib.request.urlopen(server.url + '/sw.js') as response:
        assert response.headers['Content-Type'].startswith('text/javascript')
    with urllib.request.urlopen(server.url + '/manifest.webmanifest') as response:
        assert response.headers['Content-Type'] == 'application/manifest+json'
        assert json.load(response)['start_url'] == '/'
    page.close()


def reopen_offline(device, server):
    """Read and write offline, close the browser, reopen it offline, then reconnect from the notes list."""
    note = server.upload('Offline')
    page = device.page(note, offline_copy=False)
    controlled(page, note)
    page.goto('/')  # the notes list is kept too
    page.wait_for_selector('#list a')
    device.offline(True)
    page.goto(note)
    page.wait_for_selector('#c.ready')
    assert page.evaluate("document.getElementById('toast').textContent.includes('Offline')")
    edit(page)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the stroke kept on the device')
    device.reopen(offline=True)
    page = device.page(note, offline_copy=True)
    assert ink(page) == 1, 'the stroke drawn offline is back after closing the browser'
    edit(page)
    draw(page, 360)
    wait_until(lambda: kept_strokes(page) == [2], 'both strokes kept')
    page.click('#done')
    page.click('#home')  # leaving offline works once the edits are kept
    page.wait_for_selector('#list a')
    # Closing the first browser can flush its save on the way out. Nothing may arrive twice either way.
    device.offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 2, 'the list page to send the kept strokes')
    assert len({i['id'] for i in server.edits(note)['ink']}) == 2
    wait_until(lambda: outbox(page) == [], 'the outbox to empty')
    page.close()


def stale_copy(device, server):
    """Saves made online update the offline copy, so reopening offline shows them."""
    note = server.upload('Stale')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    for y in (200, 260, 320):
        with page.expect_response(lambda r: r.request.method == 'PUT'):
            draw(page, y)
    device.offline(True)
    page.reload()
    page.wait_for_selector('#c.ready')
    assert ink(page) == 3
    device.offline(False)
    page.close()


def replaced_then_offline(device, server):
    """A note reopened online after its drawing was replaced keeps the new drawing's files for offline use, even when
    they arrive before its notes.json."""
    note = server.upload('Swap')
    page = device.page(note)
    controlled(page, note)
    page.close()
    assert server.upload('Swap', x=40) == note

    def late(route):
        time.sleep(0.3)  # notes.bin and edits.json land first
        route.continue_()

    device.context.route('**/notes.json', late)
    page = device.page(note)
    controlled(page, note)
    device.context.unroute('**/notes.json')
    meta = server.call('GET', note + 'notes.json')[0]
    generation = meta.get('generation', meta['fingerprint'])
    wait_js(
        page,
        f"""() => caches.open('{CACHE}').then(c => c.match('{note}notes.json')).then(r => r && r.json())
          .then(m => (m?.generation || m?.fingerprint) === '{generation}')""",
        'the new notes.json in the copy',
    )
    device.offline(True)
    page.reload()
    page.wait_for_selector('#c.ready')
    assert (
        page.evaluate("fetch('notes.json').then(r => r.json()).then(m => m.generation || m.fingerprint)") == generation
    )
    device.offline(False)
    page.close()


def hanging_network(device, server):
    """The network takes requests and never answers. A new tab still opens the note from the copy, without waiting
    once for each round of module imports."""
    note = server.upload('Hanging')
    page = device.page(note)
    controlled(page, note)
    device.context.route('**/*', lambda route: None)  # never answered
    started = time.monotonic()
    second = device.page(note)
    elapsed = time.monotonic() - started
    assert elapsed < 9, f'opening took {elapsed:.1f} s'
    device.context.unroute_all(behavior='ignoreErrors')
    second.close()
    page.close()


def fresh_after_idle(device, server):
    """Online, requests keep getting the server's answer past the worker's patience, not the copy."""
    note = server.upload('Idle')
    page = device.page(note)
    controlled(page, note)
    for _ in range(7):
        assert not page.evaluate("fetch('notes.json').then(r => r.headers.has('X-Concepts-Offline'))"), 'the copy'
        page.wait_for_timeout(1000)
    page.close()


def slow_first_visit(device, server):
    """On the first visit, notes.bin is still loading when the worker takes over. It is kept all the same."""
    note = server.upload('Slow')

    def late(route):
        time.sleep(1.5)
        route.continue_()

    device.context.route('**/notes.bin', late)
    page = device.page(note)
    controlled(page, note)
    device.context.unroute('**/notes.bin')
    device.offline(True)
    page.reload()
    page.wait_for_selector('#c.ready')
    device.offline(False)
    page.close()


def launch_offline(device, server):
    """A device that only ever opened a note directly can still open the installed app, the notes list, offline."""
    note = server.upload('Direct')
    page = device.page(note)
    controlled(page, note)
    wait_js(
        page, f"() => caches.open('{CACHE}').then(c => c.match('/static/home.js')).then(Boolean)", 'the notes list kept'
    )
    device.offline(True)
    page.goto('/')
    page.wait_for_selector(f'#list a[href="{note}"]')
    device.offline(False)
    page.close()


def late_edits_reply(device, server):
    """A read of edits.json goes out before a save and its reply arrives after it. The copy keeps the saved
    revision, so the note reopens offline with the stroke."""
    note = server.upload('Late')
    page = device.page(note)
    controlled(page, note)
    edit(page)
    held = []

    def hold(route):
        if held:
            return route.continue_()
        held.append((route, route.fetch()))  # the server's edits before the save

    device.context.route('**/edits.json', hold)
    copy_rev = (
        f"() => caches.open('{CACHE}').then(c => c.match('{note}edits.json')).then(r => r.json()).then(e => e.rev)"
    )
    try:
        page.evaluate("() => { fetch('edits.json'); }")
        wait_until(lambda: held, 'the read to go out', page=page)
        draw(page, 300)
        wait_until(lambda: server.edits(note).get('rev') == 1 and outbox(page) == [], 'the save to land', page=page)
        wait_js(page, f'() => ({copy_rev})().then(rev => rev === 1)', 'the saved revision in the copy')
        route, response = held[0]
        route.fulfill(response=response)
        page.wait_for_timeout(1500)  # the worker stores the reply as soon as it arrives
        assert page.evaluate(copy_rev) == 1, 'the late reply replaced the saved revision'
    finally:
        device.context.unroute_all(behavior='ignoreErrors')
    device.offline(True)
    page.reload()
    page.wait_for_selector('#c.ready')
    assert ink(page) == 1, 'the saved stroke is missing offline'
    device.offline(False)
    page.close()


def late_old_binary(device, server):
    """The old drawing's notes.bin is still downloading when another tab loads the drawing that replaced it. The copy
    keeps the new notes.bin."""
    note = server.upload('OldBin')
    page = device.page(note)
    controlled(page, note)
    held = []

    def hold(route):
        if held:
            return route.continue_()
        held.append((route, route.fetch()))  # the old drawing's file

    same = f"""async () => {{
      const hash = async r => new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer())).join();
      const kept = await (await caches.open('{CACHE}')).match('{note}notes.bin');
      return !!kept && (await hash(kept)) === (await hash(await fetch('{note}notes.bin', {{ cache: 'no-store' }})));
    }}"""
    device.context.route('**/notes.bin', hold)
    try:
        page.evaluate("() => { fetch('notes.bin'); }")
        wait_until(lambda: held, 'the old download to start', page=page)
        assert server.upload('OldBin', x=40) == note
        with urllib.request.urlopen(server.url + note + 'notes.bin') as response:
            assert response.read() != held[0][1].body(), 'the drawings must differ'
        fresh = device.page(note)
        wait_js(fresh, same, 'the new notes.bin in the copy')
        route, response = held[0]
        route.fulfill(response=response)
        fresh.wait_for_timeout(1500)  # the worker stores the reply as soon as it arrives
        assert fresh.evaluate(same), 'the old notes.bin replaced the new one'
    finally:
        device.context.unroute_all(behavior='ignoreErrors')
    fresh.close()
    page.close()


def server_errors(device, server):
    """The server, or a proxy in front of it, answers 503. A note opened before still opens from this device's copy."""
    note = server.upload('Proxy')
    page = device.page(note)
    controlled(page, note)
    page.close()
    device.context.route(re.compile(r'/n/'), lambda route: route.fulfill(status=503, body='Service Unavailable'))
    try:
        page = device.page(note)
        assert ink(page) == 0
    finally:
        device.context.unroute_all(behavior='ignoreErrors')
    page.close()


def deleted_note(device, server):
    """Deleting a note removes this device's copy the next time the notes list loads."""
    note = server.upload('Deleted')
    page = device.page(note)
    controlled(page, note)
    ident = note.split('/')[2]
    server.call('DELETE', f'/api/notes/{ident}')
    page.goto('/')
    page.wait_for_selector('#list a')
    wait_js(
        page,
        f"() => caches.open('{CACHE}').then(c => c.keys()).then(keys => !keys.some(r => r.url.includes('{ident}')))",
        'the deleted note’s copy to go',
    )
    page.close()
