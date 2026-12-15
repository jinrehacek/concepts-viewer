import json
import queue
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from websockets.exceptions import ConnectionClosedError, InvalidStatus
from websockets.sync.client import connect

import live
import server


class LiveTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.object(server, 'NOTES', tmp.name))
        ident = 'a' * 32
        self.note = Path(tmp.name, ident)
        self.note.mkdir()
        (self.note / 'notes.json').write_text('{"generation":"v1"}')
        http = self.enterContext(server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler))
        threading.Thread(target=http.serve_forever, daemon=True).start()
        self.addCleanup(http.shutdown)
        self.host = f'127.0.0.1:{http.server_port}'
        self.url = f'ws://{self.host}/n/{ident}/live?drawing='

    def join(self, generation='v1'):
        return self.enterContext(connect(self.url + generation, origin='http://' + self.host, close_timeout=1))

    def seen(self, viewer):
        """Wait until the server holds a view from this viewer. Each socket has its own thread, so frames sent on
        different sockets can arrive in either order."""
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            with live.lock:
                if any(m['viewer'] == viewer for room in live.views.values() for m in room.values()):
                    return
            time.sleep(0.01)
        self.fail(f'the server never saw {viewer}')

    def test_preview(self):
        a, b = self.join(), self.join()
        for ws in a, b:
            self.assertEqual(json.loads(ws.recv(2)), {'rev': 0})
        stroke = dict(key='abc', p=[1, 2], w=1, c=0, rev=99)
        a.send(json.dumps(stroke))
        event = json.loads(b.recv(2))
        self.assertNotIn('rev', event)
        self.assertEqual(event['p'], [1, 2])
        self.assertFalse((self.note / 'edits.json').exists())
        a.send(json.dumps(dict(stroke, p=[1])))
        with self.assertRaises(ConnectionClosedError):
            a.recv(2)
        self.assertEqual(json.loads(b.recv(2)), dict(peer=event['peer'], left=True))

    def test_views(self):
        a, b = self.join(), self.join()
        for ws in a, b:
            self.assertEqual(json.loads(ws.recv(2)), {'rev': 0})
        a.send(json.dumps(dict(view=[1, 2, 300, 200], viewer='tab-a', name='Tablet')))
        # B hasn't sent a view yet, so it may be an older viewer that can't read one.
        a.send(json.dumps(dict(key='k', p=[1, 2], w=1, c=0)))
        self.assertEqual(json.loads(b.recv(2))['key'], 'k')
        b.send(json.dumps(dict(view=[0, 0, 10, 10], viewer='tab-b')))
        cached = json.loads(b.recv(2))
        self.assertEqual((cached['viewer'], cached['name'], cached['view']), ('tab-a', 'Tablet', [1, 2, 300, 200]))
        self.assertEqual(json.loads(a.recv(2))['viewer'], 'tab-b')
        c = self.join()
        self.assertEqual(json.loads(c.recv(2)), {'rev': 0})
        c.send(json.dumps(dict(view=[0, 0, 10, 10], viewer='tab-c', follow='tab-a')))
        self.assertEqual({json.loads(c.recv(2))['viewer'] for _ in range(2)}, {'tab-a', 'tab-b'})
        for ws in a, b:
            self.assertEqual(json.loads(ws.recv(2))['follow'], 'tab-a')
        a.send(json.dumps(dict(view=[1, 2, 0, 200], viewer='tab-a')))
        with self.assertRaises(ConnectionClosedError):
            a.recv(2)
        self.assertTrue(json.loads(b.recv(2))['left'])

    def test_viewer_ids(self):
        a, b = self.join(), self.join()
        for ws in a, b:
            self.assertEqual(json.loads(ws.recv(2)), {'rev': 0})
        a.send(json.dumps(dict(view=[0, 0, 10, 10], viewer='tab-a', secret='page-a')))
        self.seen('tab-a')
        # A duplicated tab starts with the same id but not the page's secret. It is asked for a new id, once per view
        # it sent before the answer, and nobody sees the copy.
        for _ in range(2):
            b.send(json.dumps(dict(view=[5, 5, 10, 10], viewer='tab-a', secret='page-b')))
        for _ in range(2):
            self.assertEqual(json.loads(b.recv(2)), {'taken': 'tab-a'})
        b.send(json.dumps(dict(view=[5, 5, 10, 10], viewer='tab-b', secret='page-b')))
        cached = json.loads(b.recv(2))
        self.assertEqual(cached['viewer'], 'tab-a')
        self.assertNotIn('secret', cached)
        self.assertEqual(json.loads(a.recv(2))['viewer'], 'tab-b')
        # The same page reconnecting before its old socket is gone keeps its id.
        c = self.join()
        self.assertEqual(json.loads(c.recv(2)), {'rev': 0})
        c.send(json.dumps(dict(view=[1, 1, 10, 10], viewer='tab-a', secret='page-a')))
        self.assertEqual(json.loads(c.recv(2))['viewer'], 'tab-b')
        self.assertEqual(json.loads(b.recv(2))['view'], [1, 1, 10, 10])
        # Its old connection is closed, so a late frame from it can't take the id back.
        with self.assertRaises(ConnectionClosedError):
            a.recv(2)
        self.assertTrue(json.loads(b.recv(2))['left'])
        self.assertTrue(json.loads(c.recv(2))['left'])
        # A socket can't speak for another viewer once it has one.
        b.send(json.dumps(dict(view=[9, 9, 10, 10], viewer='tab-a', secret='page-a')))
        with self.assertRaises(ConnectionClosedError):
            b.recv(2)
        self.assertTrue(json.loads(c.recv(2))['left'])

    def test_views_never_disconnect(self):
        room, outbox = ('note', 'v1'), queue.Queue(maxsize=64)
        reader = type('Socket', (), {'socket': None})()
        with patch.dict(live.rooms, {room: {reader: outbox}}), patch.dict(live.views, {room: {reader: {}}}):
            for n in range(200):
                live.publish(room, dict(peer='p', view=[n, 0, 1, 1], viewer='v'))
            live.publish(room, dict(peer='p', key='k', p=[0, 0], w=1, c=0))
        self.assertEqual(outbox.qsize(), 34)  # 33 views, then the ink
        self.assertIn('key', json.loads(list(outbox.queue)[-1]))

    def test_origin_and_generation(self):
        with self.assertRaises(InvalidStatus) as rejected:
            connect(self.url + 'v1', origin='https://other.invalid')
        self.assertEqual(rejected.exception.response.status_code, 403)
        stale = self.join('v0')
        with self.assertRaises(ConnectionClosedError):
            stale.recv(2)
        self.assertEqual(stale.close_code, 1008)
