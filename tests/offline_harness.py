"""What the offline scenarios share: the server as a subprocess, a browser profile per scenario, and helpers.

See tests/offline.py, which runs them.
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
import urllib.request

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
