"""The HTTP contract the browser code relies on, against the real ASGI server on a disposable data folder."""

import asyncio
import gzip
import http.client
import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from django.test import override_settings
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect

import asgi
import server
import storage
from test_viewer import IDENT, drawing

WRITE = {'X-Concepts-Action': '1'}


class Http(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        paths = {k.upper(): str(self.root / k) for k in ('notes', 'archive', 'pending', 'tmp')}
        self.enterContext(patch.multiple(storage, DATA=tmp.name, LIBRARY=str(self.root / 'library.json'), **paths))
        storage.initialize()
        self.url = self.enterContext(server.running())
        self.host = urlsplit(self.url).netloc

    def request(self, method, path, body=None, headers=()):
        conn = http.client.HTTPConnection(self.host, timeout=30)
        self.addCleanup(conn.close)
        conn.request(method, path, body=body, headers=dict(headers))
        response = conn.getresponse()
        return response, response.read()

    def upload(self, x=10, name='Test.concepts'):
        response, body = self.request('POST', '/api/notes', drawing(x), {**WRITE, 'X-Filename': name})
        self.assertEqual(response.status, 201, body)
        return json.loads(body)

    def save(self, ident, state, rev, drawing_id):
        headers = {**WRITE, 'X-Edits-Rev': str(rev), 'X-Concepts-Drawing': drawing_id}
        response, body = self.request('PUT', f'/api/notes/{ident}/edits', json.dumps(state), headers)
        return response.status, json.loads(body)

    def test_pages_and_headers(self):
        response, body = self.request('GET', '/')
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('Content-Type'), 'text/html; charset=utf-8')
        self.assertIn("frame-ancestors 'none'", response.getheader('Content-Security-Policy'))
        self.assertIn("style-src 'self' 'unsafe-inline'", response.getheader('Content-Security-Policy'))
        self.assertEqual(response.getheader('X-Content-Type-Options'), 'nosniff')
        self.assertEqual(response.getheader('X-Robots-Tag'), 'noindex, nofollow')
        self.assertNotIn(b'/palette.png', body)
        self.assertNotIn(b'{{home_link}}', body)
        self.assertEqual(self.request('GET', '/archive/')[0].status, 200)
        self.assertEqual(self.request('GET', '/palette.png')[0].status, 404)
        response, body = self.request('GET', '/healthz')
        self.assertEqual((response.status, json.loads(body)), (200, {'ok': True}))
        response, body = self.request('GET', '/favicon.svg')
        self.assertEqual((response.status, response.getheader('Content-Type')), (200, 'image/svg+xml'))
        etag = response.getheader('ETag')
        response, body = self.request('GET', '/favicon.svg', headers={'If-None-Match': etag})
        self.assertEqual((response.status, body, response.getheader('ETag')), (304, b'', etag))
        response, body = self.request('HEAD', '/favicon.svg')
        self.assertEqual(body, b'')
        self.assertGreater(int(response.getheader('Content-Length')), 0)
        for path in ('/nope', '/static/../server.py', '/api/notes/x', f'/n/{IDENT}/'):
            response, body = self.request('GET', path)
            self.assertEqual(response.status, 404, path)
            self.assertIn('error', json.loads(body))
        self.assertEqual(self.request('OPTIONS', '/api/notes')[0].status, 404)

    def test_note_lifecycle(self):
        note = self.upload()
        ident = note['id']
        self.assertEqual((ident, note['url'], note['title']), (IDENT, f'/n/{IDENT}/', 'Test'))
        response, _ = self.request('GET', f'/n/{ident}')
        self.assertEqual((response.status, response.getheader('Location')), (308, f'/n/{ident}/'))
        self.assertEqual(self.request('GET', f'/n/{ident}/')[0].status, 200)
        response, body = self.request('GET', f'/n/{ident}/notes.bin', headers={'Accept-Encoding': 'gzip'})
        self.assertEqual(response.status, 200)
        if response.getheader('Content-Encoding') == 'gzip':
            body = gzip.decompress(body)
        self.assertEqual(body, (self.root / 'notes' / ident / 'notes.bin').read_bytes())
        self.assertEqual(response.getheader('Vary'), 'Accept-Encoding')
        self.assertEqual(json.loads(self.request('GET', f'/n/{ident}/profile.json')[1]), {})
        self.assertEqual([n['id'] for n in json.loads(self.request('GET', '/api/notes')[1])], [ident])

        response, body = self.request('GET', f'/n/{ident}/edits.json')
        self.assertEqual((json.loads(body), response.getheader('Cache-Control')), ({}, 'no-store'))
        generation = response.getheader('X-Concepts-Drawing')
        ink = {'ink': [dict(id='a', p=[0, 0, 1, 1], w=1, c=0)]}
        self.assertEqual(self.save(ident, ink, 0, generation), (200, dict(ok=True, rev=1, merged=False)))
        self.assertEqual(self.save(ident, ink, 0, 'old')[0], 409)
        self.assertEqual(json.loads(self.request('GET', f'/n/{ident}/edits.json')[1])['rev'], 1)

        rename = json.dumps({'title': ' New  name '})
        response, body = self.request(
            'PATCH', f'/api/notes/{ident}', rename, {**WRITE, 'Content-Length': f'{len(rename):06d}'}
        )
        self.assertEqual(json.loads(body), dict(ok=True, title='New name'))
        layout = {'order': ['f:a', ident], 'folders': {'a': {'name': 'A', 'notes': []}}}
        self.assertEqual(self.request('PUT', '/api/library', json.dumps(layout), WRITE)[0].status, 200)
        stored = json.loads(self.request('GET', '/api/library')[1])
        response, body = self.request('HEAD', '/api/library')
        self.assertEqual((response.status, body), (200, b''))
        self.assertEqual(stored['order'], ['f:a', ident])

        # Replacing the drawing archives the old one with its edits.
        self.assertEqual(self.upload(50)['id'], ident)
        (archived,) = json.loads(self.request('GET', '/api/archive')[1])
        response, body = self.request('GET', f'/archive/{archived["id"]}/edits.json')
        self.assertEqual(json.loads(body)['rev'], 1)
        self.assertEqual(self.request('DELETE', f'/api/notes/{ident}', headers=WRITE)[0].status, 200)
        self.assertEqual(self.request('GET', f'/n/{ident}/')[0].status, 404)

    def test_write_guards(self):
        self.assertEqual(self.request('POST', '/api/notes', drawing())[0].status, 403)
        self.assertEqual(self.request('POST', '/api/notes', b'not a zip', WRITE)[0].status, 422)
        response, body = self.request('PATCH', f'/api/notes/{IDENT}', 'x' * 5000, WRITE)
        self.assertEqual(response.status, 413)
        # An oversized upload is refused from its headers, before any of the body is read.
        conn = http.client.HTTPConnection(self.host, timeout=10)
        self.addCleanup(conn.close)
        conn.putrequest('POST', '/api/notes')
        for k, v in {**WRITE, 'Content-Length': str(3 * 2**30)}.items():
            conn.putheader(k, v)
        conn.endheaders()
        conn.send(b'PK' * 1000)
        response = conn.getresponse()
        self.assertEqual(response.status, 413)
        self.assertIn('GB limit', json.loads(response.read())['error'])
        self.assertFalse(any((self.root / 'tmp').iterdir()))
        conn = http.client.HTTPConnection(self.host, timeout=10)
        self.addCleanup(conn.close)
        conn.request('POST', '/api/notes', body=iter([b'PK']), headers={**WRITE, 'Transfer-Encoding': 'chunked'})
        self.assertEqual(conn.getresponse().status, 411)
        # Without the write header, even a body within the limit is refused unread.
        conn = http.client.HTTPConnection(self.host, timeout=10)
        self.addCleanup(conn.close)
        conn.putrequest('POST', '/api/notes')
        conn.putheader('Content-Length', str(2**30))
        conn.endheaders()
        conn.send(b'PK' * 1000)
        self.assertEqual(conn.getresponse().status, 403)
        # A length too long for int(): uvicorn refuses it as malformed before the app sees it.
        response, body = self.request('POST', '/api/notes', headers={**WRITE, 'Content-Length': '9' * 5000})
        self.assertEqual(response.status, 400)

    def test_overlong_length_is_refused_unread(self):
        """Behind a server that passes such a header on, the guard must not crash in int()."""
        seen = {}

        async def app(scope, receive, send):
            seen['message'] = await receive()

        async def receive():
            raise AssertionError('the body was read')

        headers = [(b'x-concepts-action', b'1'), (b'content-length', b'9' * 5000)]
        scope = dict(type='http', method='POST', path='/api/notes', headers=headers)
        asyncio.run(asgi.limit_bodies(app)(scope, receive, None))
        self.assertEqual(seen['message']['body'], b'')

    def test_saves_reach_live_rooms_while_uploads_install(self):
        """Many sockets, crossing saves and a slow upload at once: no room stalls and revisions only rise."""
        ident = self.upload()['id']
        generation = self.request('GET', f'/n/{ident}/edits.json')[0].getheader('X-Concepts-Drawing')
        sockets = [
            self.enterContext(
                connect(f'ws://{self.host}/n/{ident}/live?drawing={generation}', origin=self.url, close_timeout=1)
            )
            for _ in range(12)
        ]
        for ws in sockets:
            self.assertEqual(json.loads(ws.recv(5)), {'rev': 0})
        export = storage.exporter.export
        installing = threading.Event()

        def slow_export(*args):
            installing.set()
            time.sleep(1)
            return export(*args)

        def save(n):
            ink = {'ink': [dict(id=f's{n}', p=[0, 0, 1, 1], w=1, c=0)]}
            return self.save(ident, ink, 0, generation)

        with patch.object(storage.exporter, 'export', slow_export), ThreadPoolExecutor(16) as pool:
            other = pool.submit(self.upload, 10, 'Other.concepts')
            installing.wait(5)
            started = time.monotonic()
            self.assertEqual(self.request('GET', '/healthz')[0].status, 200)
            self.assertLess(time.monotonic() - started, 0.5, 'a build blocked other requests')
            results = list(pool.map(save, range(20)))
            self.assertEqual(other.result()['title'], 'Other')
        self.assertEqual(sorted(r['rev'] for _, r in results), list(range(1, 21)))
        stored = json.loads(self.request('GET', f'/n/{ident}/edits.json')[1])
        self.assertEqual(len(stored['ink']), 20)
        for ws in sockets:
            revs = [json.loads(ws.recv(5))['rev'] for _ in range(20)]
            self.assertEqual(sorted(revs), list(range(1, 21)))
        # A preview still crosses the room afterwards.
        sockets[0].send(json.dumps(dict(key='k', p=[1, 2], w=1, c=0)))
        self.assertEqual(json.loads(sockets[-1].recv(5))['key'], 'k')

    def test_rooms_keep_moving_while_saves_wait(self):
        """A socket that joins waits for the save lock in a thread. The event loop, and everyone else, doesn't."""
        ident = self.upload()['id']
        generation = self.request('GET', f'/n/{ident}/edits.json')[0].getheader('X-Concepts-Drawing')
        url = f'ws://{self.host}/n/{ident}/live?drawing={generation}'
        a, b = (self.enterContext(connect(url, origin=self.url, close_timeout=1)) for _ in range(2))
        for ws in a, b:
            self.assertEqual(json.loads(ws.recv(5)), {'rev': 0})
        release = threading.Event()

        def hold():
            with storage.edits_lock:
                release.wait(10)

        holder = threading.Thread(target=hold)
        holder.start()
        try:
            late = self.enterContext(connect(url, origin=self.url, close_timeout=1, open_timeout=5))
            started = time.monotonic()
            a.send(json.dumps(dict(key='k', p=[1, 2], w=1, c=0)))
            self.assertEqual(json.loads(b.recv(1))['key'], 'k')
            self.assertEqual(self.request('GET', '/healthz')[0].status, 200)
            self.assertLess(time.monotonic() - started, 0.3)
            with self.assertRaises(TimeoutError):
                late.recv(0.2)  # still waiting to join
        finally:
            release.set()
            holder.join()
        self.assertEqual(json.loads(late.recv(5)), {'rev': 0})

    def test_allowed_hosts(self):
        ident = self.upload()['id']
        with override_settings(ALLOWED_HOSTS=['example.com']):
            response, body = self.request('GET', '/api/notes', headers={'Host': 'evil.test'})
            self.assertEqual((response.status, json.loads(body)), (400, {'error': 'Bad request.'}))
            self.assertEqual(self.request('GET', '/api/notes', headers={'Host': 'example.com'})[0].status, 200)
            self.assertEqual(self.request('GET', '/healthz')[0].status, 200)
            with self.assertRaises(InvalidStatus) as refused:
                connect(f'ws://{self.host}/n/{ident}/live', origin=self.url)
            self.assertEqual(refused.exception.response.status_code, 400)

    def test_upload_survives_a_client_that_hangs_up(self):
        """A client that leaves while its upload is being built doesn't stop the build or leak its work folder."""
        export, building = storage.exporter.export, threading.Event()

        def slow_export(*args):
            building.set()
            time.sleep(0.5)
            return export(*args)

        body = drawing()
        with patch.object(storage.exporter, 'export', slow_export):
            conn = http.client.HTTPConnection(self.host, timeout=10)
            conn.putrequest('POST', '/api/notes')
            for k, v in {**WRITE, 'X-Filename': 'Gone.concepts', 'Content-Length': str(len(body))}.items():
                conn.putheader(k, v)
            conn.endheaders()
            conn.send(body)
            self.assertTrue(building.wait(5))
            conn.close()
            started = time.monotonic()
            self.assertEqual(self.request('GET', '/healthz')[0].status, 200)
            self.assertLess(time.monotonic() - started, 0.3)
            deadline = time.monotonic() + 10
            while not (self.root / 'notes' / IDENT).exists() or any((self.root / 'tmp').iterdir()):
                self.assertLess(time.monotonic(), deadline, 'the build stopped or left its work folder')
                time.sleep(0.05)
        self.assertEqual(json.loads(self.request('GET', f'/n/{IDENT}/notes.json')[1])['title'], 'Gone')

    def test_live_refusals(self):
        ident = self.upload()['id']
        missing = f'ws://{self.host}/n/{"b" * 32}/live?drawing=x'
        with self.assertRaises(InvalidStatus) as refused:
            connect(missing, origin=self.url)
        self.assertEqual(refused.exception.response.status_code, 404)
        self.assertEqual(self.request('GET', f'/n/{ident}/live')[0].status, 426)


if __name__ == '__main__':
    unittest.main()
