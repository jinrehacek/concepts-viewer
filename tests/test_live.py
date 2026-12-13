import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from websockets.exceptions import InvalidStatus, ConnectionClosedError
from websockets.sync.client import connect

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

    def test_origin_and_generation(self):
        with self.assertRaises(InvalidStatus) as rejected:
            connect(self.url + 'v1', origin='https://other.invalid')
        self.assertEqual(rejected.exception.response.status_code, 403)
        stale = self.join('v0')
        with self.assertRaises(ConnectionClosedError):
            stale.recv(2)
        self.assertEqual(stale.close_code, 1008)
