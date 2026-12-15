"""Offline use in a real browser: the service worker, the outbox of unsaved edits and reconnecting.

Starts the server as a subprocess (`python app/server.py`), so it runs against either server implementation, and
can stop and restart it on the same port. Each scenario gets its own browser profile, which is kept across
"closing the browser" by reopening a persistent context on the same folder. Run after `npm run build`:

    PYTHONPATH=app uv run python tests/offline.py
"""

import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright

from test_viewer import drawing

CACHE = 'concepts-offline-v1'
# The note's live connection, which a test can keep silent so that only the code under test updates the page.
LIVE = re.compile(r'/live(\?|$)')


def silent(ws):
    pass


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Reads this device's outbox of unsaved edits.
OUTBOX = """() => window.__outbox = () => new Promise((resolve, reject) => {
  const open = indexedDB.open('concepts-offline', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('outbox', {keyPath: 'key'});
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const get = open.result.transaction('outbox').objectStore('outbox').getAll();
    get.onsuccess = () => { open.result.close(); resolve(get.result); };
  };
})"""


class Server:
    def __init__(self):
        self.data = tempfile.mkdtemp()
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            self.port = s.getsockname()[1]
        self.url = f'http://127.0.0.1:{self.port}'
        self.process = None
        self.start()

    def start(self):
        env = dict(os.environ, PORT=str(self.port), DATA_DIR=self.data, SHOW_PALETTE='0')
        self.process = subprocess.Popen(
            [sys.executable, 'app/server.py'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        for _ in range(100):
            try:
                urllib.request.urlopen(self.url + '/healthz', timeout=1)
                return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError('server did not start')

    def stop(self):
        self.process.terminate()
        self.process.wait(10)

    def call(self, method, path, body=None, headers=None):
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            self.url + path, data=data, method=method, headers={'X-Concepts-Action': '1', **(headers or {})}
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response), dict(response.headers)

    def upload(self, name, x=10):
        return self.call('POST', '/api/notes', drawing(x), {'X-Filename': name + '.concepts'})[0]['url']

    def edits(self, note):
        return self.call('GET', note + 'edits.json')[0]

    def put(self, note, state, rev):
        meta = self.call('GET', note + 'notes.json')[0]
        headers = {
            'X-Edits-Rev': str(rev),
            'X-Concepts-Drawing': meta.get('generation', meta['fingerprint']),
            'Content-Type': 'application/json',
        }
        return self.call('PUT', f'/api/notes/{meta["id"]}/edits', state, headers)[0]


def stroke(sid, x):
    return dict(id=sid, p=[x, 0, x + 5, 5], w=1, c=0xFF000000, t=0)


def wait_until(check, what, seconds=15, page=None):
    """Polls check(). Pass the page when a route handler must run meanwhile: the sync API only dispatches
    events inside its own calls."""
    end = time.time() + seconds
    while time.time() < end:
        value = check()
        if value:
            return value
        if page:
            page.wait_for_timeout(100)
        else:
            time.sleep(0.1)
    raise AssertionError(f'timed out waiting for {what}')


class Device:
    """One browser profile. reopen() is closing the browser and starting it again."""

    def __init__(self, pw, server):
        self.pw, self.server, self.profile, self.context = pw, server, tempfile.mkdtemp(), None
        self.errors, self.log = [], []
        self.reopen()

    def reopen(self, offline=False):
        if self.context:
            self.context.close()
        self.context = self.pw.chromium.launch_persistent_context(
            self.profile,
            base_url=self.server.url,
            executable_path=os.getenv('CHROMIUM'),
            args=['--enable-unsafe-swiftshader'],
            viewport=dict(width=1100, height=760),
        )
        self.context.add_init_script(f'({OUTBOX})()')
        # The worker's own requests too, which pages don't report.
        self.context.on(
            'requestfailed', lambda r: self.log.append(f'failed {r.url} {r.failure} worker={bool(r.service_worker)}')
        )
        self.context.set_offline(offline)
        for page in self.context.pages:
            page.close()
        return self

    def page(self, path, offline_copy=None):
        page = self.context.new_page()
        page.set_default_timeout(10000)
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        page.on('console', lambda m: self.log.append(m.text))
        page.goto(path)
        page.wait_for_selector('#c.ready' if path.startswith('/n/') else 'h1')
        if offline_copy is not None:
            assert page.evaluate("document.getElementById('toast').textContent.includes('Offline')") == offline_copy
        return page

    def kill_tabs(self):
        """Kills this browser's renderer processes, as a crash or the OS would: no pagehide, no unload.
        CDP's Page.crash never answers, so the sync API would wait for it forever."""
        procs = {}
        for pid in filter(str.isdigit, os.listdir('/proc')):
            try:
                with open(f'/proc/{pid}/cmdline', 'rb') as f:
                    cmd = f.read()  # Chrome rewrites its argv into one string, so match substrings
                with open(f'/proc/{pid}/stat') as f:
                    parent = int(f.read().rsplit(')', 1)[1].split()[1])
            except OSError:
                continue
            procs[int(pid)] = (parent, cmd)
        flag = f'--user-data-dir={self.profile}'.encode()
        browser = next(pid for pid, (_, cmd) in procs.items() if flag in cmd and b'--type=' not in cmd)

        def descends(pid):
            while pid in procs and pid != browser:
                pid = procs[pid][0]
            return pid == browser

        for pid, (_, cmd) in procs.items():
            if b'--type=renderer' in cmd and descends(pid):
                os.kill(pid, signal.SIGKILL)

    def offline(self, on):
        self.context.set_offline(on)

    def close(self):
        self.context.close()
        assert not self.errors, self.errors


CACHED = f"""async () => {{
  const keys = await (await caches.open('{CACHE}')).keys();
  return {{ controlled: !!navigator.serviceWorker.controller, urls: keys.map(r => new URL(r.url).pathname) }};
}}"""


def wait_js(page, script, what):
    """Polls a script that may return a promise. wait_for_function takes a promise itself as a truthy answer."""
    wait_until(lambda: page.evaluate(script), what, page=page)


def controlled(page, note):
    """The worker controls the page and has kept everything the page loaded, as a reader would wait for."""
    page.wait_for_function('() => navigator.serviceWorker.controller !== null')
    missing = []

    def kept():
        missing[:] = page.evaluate(
            f"""async () => {{
              const cache = await caches.open('{CACHE}');
              const loaded = performance.getEntriesByType('resource').map(e => e.name);
              const urls = [location.href, ...loaded, '{note}notes.bin']
                .filter(u => !u.startsWith('http') || u.startsWith(location.origin))
                .filter(u => !u.includes('/live') && !u.includes('/api/notes/'));
              const hits = await Promise.all(urls.map(u => cache.match(u, {{ignoreVary: true}})));
              return urls.filter((u, i) => !hits[i]);
            }}"""
        )
        return not missing

    try:
        wait_until(kept, 'the copy of everything the page loaded', page=page)
    except AssertionError as error:
        raise AssertionError(f'{error}, missing {missing}') from None


def edit(page):
    page.click('#pick')
    page.click('[data-tool=pen]')


def draw(page, y, x0=300, x1=500):
    page.mouse.move(x0, y)
    page.mouse.down()
    page.mouse.move(x1, y, steps=6)
    page.mouse.up()


def ink(page):
    return page.evaluate('window.__viewer.state().ink')


def outbox(page):
    return page.evaluate('window.__outbox()')


def kept_strokes(page):
    """Strokes in the newest unsaved state of each outbox record."""
    counts = []
    for record in outbox(page):
        state = record['draft'] or (record['attempt'] or {}).get('body') or record['base']
        counts.append(len(json.loads(state).get('ink', [])))
    return counts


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


def hang_read(device, nth):
    """In pages opened from now on, the nth read of edits.json that skips the worker never returns unless aborted.
    A Playwright route that never answered didn't hold such a read: the page still opened after 5 seconds."""
    device.context.add_init_script(
        """(() => {
      const fetch = window.fetch;
      window.__reads = 0;
      window.fetch = function (url, init) {
        if (init?.cache !== 'no-store' || !String(url).endsWith('edits.json') || ++window.__reads !== NTH)
          return fetch.apply(this, arguments);
        return new Promise((_, fail) => init.signal?.addEventListener('abort', () => fail(init.signal.reason)));
      };
    })()""".replace('NTH', str(nth))
    )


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


def main():
    server = Server()
    scenarios = [
        installable,
        reopen_offline,
        stale_copy,
        remote_while_offline,
        history_expired,
        lost_answer,
        crash_mid_save,
        two_tabs,
        server_restart,
        replaced_while_offline,
        storage_full,
        drained_from_list,
        list_read_hangs,
        replaced_then_offline,
        hanging_network,
        fresh_after_idle,
        slow_first_visit,
        list_retries,
        launch_offline,
        hanging_recovery,
        recovery_refetch_hangs,
        late_edits_reply,
        offline_reset,
        recovery_read_hangs,
        late_old_binary,
        server_errors,
        merged_copy,
        refetch_other_drawing,
        ack_after_replace,
        merged_orphan,
        copy_full,
        merged_then_moved_on,
        expired_reset,
        copy_full_drain,
        copy_full_offline,
        unkept_expired_reset,
        deleted_note,
    ]
    only = set(sys.argv[1:])
    try:
        with sync_playwright() as pw:
            for scenario in scenarios:
                if only and scenario.__name__ not in only:
                    continue
                device = Device(pw, server)
                try:
                    scenario(device, server)
                except BaseException:
                    # What the pages said, and what they show, help more than the timeout.
                    traceback.print_exc()
                    for page in device.context.pages:
                        try:
                            print(page.url, page.evaluate("document.getElementById('status')?.textContent"))
                            print('cached:', page.evaluate(CACHED))
                        except Exception as error:
                            print(page.url, error)
                    print('\n'.join(line for line in device.log if 'GL Driver' not in line)[-4000:])
                    raise
                finally:
                    device.close()
                print('ok', scenario.__name__, flush=True)
    finally:
        server.stop()
    print('Offline passed: install, reopen offline, merges, lost answers, crashes, two tabs, restarts, replacement.')


if __name__ == '__main__':
    try:
        main()
    except urllib.error.HTTPError as error:
        print(error.read().decode(), file=sys.stderr)
        raise
