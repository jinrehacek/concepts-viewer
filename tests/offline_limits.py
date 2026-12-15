"""Offline scenarios at the edges: storage that is full, and putting everything back."""

import urllib.parse

from offline_harness import (
    LIVE,
    controlled,
    draw,
    edit,
    ink,
    kept_strokes,
    outbox,
    silent,
    stroke,
    wait_until,
)


def storage_full(device, server):
    """The device can't store unsaved work. The reader is told, can't leave offline, and saving resumes online."""
    note = server.upload('Full')
    page = device.context.new_page()
    page.add_init_script("""(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (window.full) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return put.apply(this, args);
      };
    })()""")
    page.add_init_script('window.full = true')
    page.goto(note)
    page.wait_for_selector('#c.ready')
    controlled(page, note)
    edit(page)
    device.offline(True)
    draw(page, 300)
    # 'couldn’t keep' shows first, then the failed send replaces it with this warning.
    page.wait_for_function("() => document.getElementById('toast').textContent.includes('Keep this page open')")
    page.click('#done')
    page.click('#home')
    page.wait_for_timeout(500)
    assert urllib.parse.urlsplit(page.url).path == note, 'left the page with changes it couldn’t keep'
    assert outbox(page) == []
    device.offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the save once online')
    page.close()


def offline_reset(device, server):
    """Putting everything back offline: refused while earlier edits wait, else kept, shown after the reload, and
    sent on reconnecting."""
    note = server.upload('Reset')
    page = device.page(note)
    controlled(page, note)
    page.on('dialog', lambda dialog: dialog.accept())
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1], 'the offline stroke kept')
    page.click('#reset')
    page.wait_for_function("() => document.getElementById('toast').textContent.includes('put everything back')")
    assert kept_strokes(page) == [1], 'the refused reset replaced the kept stroke'
    device.offline(False)
    wait_until(
        lambda: len(server.edits(note).get('ink', [])) == 1 and outbox(page) == [], 'the stroke saved', page=page
    )
    device.offline(True)
    with page.expect_navigation():
        page.click('#reset')
    page.wait_for_selector('#c.ready')
    assert ink(page) == 0, 'the reload shows the strokes the reset removes'
    assert kept_strokes(page) == [0]
    device.offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    wait_until(lambda: server.edits(note).get('ink') == [] and outbox(page) == [], 'the reset sent', page=page)
    page.close()


def copy_full(device, server):
    """The offline copy can't be written when a save is answered, for example because storage is full. The tab keeps
    a record of the save, so the note still reopens offline with it."""
    note = server.upload('CopyFull')
    page = device.page(note)
    controlled(page, note)
    page.evaluate("""() => {
      const put = Cache.prototype.put;
      Cache.prototype.put = function (...args) {
        if (!String(args[0]).endsWith('edits.json')) return put.apply(this, args);
        return Promise.reject(new DOMException('Quota exceeded', 'QuotaExceededError'));
      };
    }""")
    edit(page)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the save', page=page)
    wait_until(lambda: kept_strokes(page) == [1], 'a record of the saved stroke', page=page)
    page.close()
    device.offline(True)
    page = device.page(note)
    assert ink(page) == 1, 'the saved stroke is missing offline'
    device.offline(False)
    page.close()


def expired_reset(device, server):
    """Putting everything back after the server's history moved past the tab's revision. The reload merges the reset
    on this device like any expired save: this tab's stroke goes, the others' stay."""
    note = server.upload('ExpiredReset')
    device.context.route_web_socket(LIVE, silent)
    page = device.page(note)
    controlled(page, note)
    page.on('dialog', lambda dialog: dialog.accept())
    edit(page)
    draw(page, 300)
    saved = lambda: len(server.edits(note).get('ink', [])) == 1 and outbox(page) == []  # noqa: E731
    wait_until(saved, 'the stroke saved', page=page)
    state = server.edits(note)
    rev = state.pop('rev')
    for k in range(55):  # more than edits.KEEP_REVISIONS
        state['ink'].append(stroke(f'r{k}', 600 + k))
        rev = server.put(note, state, rev)['rev']
    with page.expect_navigation():
        page.click('#reset')
    others = [f'r{k}' for k in range(55)]
    wait_until(lambda: [i['id'] for i in server.edits(note)['ink']] == others, 'the reset merged and sent', page=page)
    wait_until(lambda: outbox(page) == [], 'the outbox to empty', page=page)
    page.close()


def copy_full_drain(device, server):
    """The notes list sends two closed tabs' records while the copy can't be written. The first was already answered
    and only waits for its copy. That doesn't hold up the second, which still has a stroke to send. Once there is
    room, the notes list tries the copies again."""
    full = """() => {
      const put = Cache.prototype.put;
      window.full = true;
      Cache.prototype.put = function (...args) {
        if (!window.full || !String(args[0]).endsWith('edits.json')) return put.apply(this, args);
        return Promise.reject(new DOMException('Quota exceeded', 'QuotaExceededError'));
      };
    }"""
    first, second = server.upload('CopyFullFirst'), server.upload('CopyFullSecond')
    page = device.page(first)
    controlled(page, first)
    page.evaluate(full)
    edit(page)
    draw(page, 300)
    wait_until(lambda: len(server.edits(first).get('ink', [])) == 1, 'the first save', page=page)
    wait_until(lambda: kept_strokes(page) == [1], 'a record of the saved stroke', page=page)
    page.close()
    page = device.page(second)
    controlled(page, second)
    edit(page)
    device.offline(True)
    draw(page, 300)
    wait_until(lambda: kept_strokes(page) == [1, 1], 'the offline stroke kept')
    page.close()
    device.offline(False)
    device.context.add_init_script(f'({full})()')
    home = device.page('/')
    wait_until(lambda: len(server.edits(second).get('ink', [])) == 1, 'the second record sent', page=home)
    # Both records stay, with nothing left to send, until the copy can take them.
    emptied = lambda: all(r['attempt'] is None and r['draft'] is None for r in outbox(home))  # noqa: E731
    wait_until(emptied, 'both records waiting for the copy', page=home)
    assert len(outbox(home)) == 2
    home.evaluate('window.full = false')
    wait_until(lambda: outbox(home) == [], 'the copies written once there is room', seconds=20, page=home)
    home.close()


def copy_full_offline(device, server):
    """A tab's save is answered while the copy can't be written, and the copy still can't be written when the note
    reopens offline. The note opens with the record of the save."""
    note = server.upload('CopyFullOffline')
    page = device.page(note)
    controlled(page, note)
    device.context.add_init_script("""(() => {
      const put = Cache.prototype.put;
      Cache.prototype.put = function (...args) {
        if (!String(args[0]).endsWith('edits.json')) return put.apply(this, args);
        return Promise.reject(new DOMException('Quota exceeded', 'QuotaExceededError'));
      };
    })()""")
    page.reload()
    page.wait_for_selector('#c.ready')
    edit(page)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the save', page=page)
    wait_until(lambda: kept_strokes(page) == [1], 'a record of the saved stroke', page=page)
    page.close()
    device.offline(True)
    page = device.page(note)
    assert ink(page) == 1, 'the saved stroke is missing offline'
    assert kept_strokes(page) == [1]
    device.offline(False)
    page.close()


def unkept_expired_reset(device, server):
    """Putting everything back when the device can't keep it and the server's history moved past the tab. A reload
    would lose the reset, so the page stays and says so."""
    note = server.upload('UnkeptReset')
    device.context.route_web_socket(LIVE, silent)
    page = device.context.new_page()
    page.add_init_script("""(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (window.full) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return put.apply(this, args);
      };
    })()""")
    page.goto(note)
    page.wait_for_selector('#c.ready')
    controlled(page, note)
    page.on('dialog', lambda dialog: dialog.accept())
    edit(page)
    draw(page, 300)
    wait_until(lambda: len(server.edits(note).get('ink', [])) == 1, 'the stroke saved', page=page)
    state = server.edits(note)
    rev = state.pop('rev')
    for k in range(55):  # more than edits.KEEP_REVISIONS
        state['ink'].append(stroke(f'r{k}', 600 + k))
        rev = server.put(note, state, rev)['rev']
    page.evaluate('window.full = window.stayed = true')
    page.click('#reset')
    page.wait_for_function("() => document.getElementById('toast').textContent.includes('too far behind')")
    page.wait_for_timeout(1000)
    assert page.evaluate('window.stayed === true'), 'the page reloaded and lost the reset'
    assert len(server.edits(note)['ink']) == 56
    page.close()
