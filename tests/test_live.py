import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from websockets.exceptions import ConnectionClosedError, InvalidStatus
from websockets.sync.client import connect

import live
import server
import storage


class LiveTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.object(storage, 'NOTES', tmp.name))
        ident = 'a' * 32
        self.note = Path(tmp.name, ident)
        self.note.mkdir()
        (self.note / 'notes.json').write_text('{"generation":"v1"}')
        self.host = self.enterContext(server.running()).removeprefix('http://')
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
        # A's frames are handled in order, so once B sees A's ink, the server holds A's view and A owns the id.
        a.send(json.dumps(dict(key='barrier', p=[0, 0], w=1, c=0)))
        self.assertEqual(json.loads(b.recv(2))['key'], 'barrier')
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
        async def flood():
            stalled = []
            outbox = live.Outbox(lambda: stalled.append(True))
            room, reader = ('note', 'v1'), object()
            with patch.dict(live.rooms, {room: {reader: outbox}}), patch.dict(live.views, {room: {reader: {}}}):
                for n in range(200):
                    live.publish(room, dict(peer='p', view=[n, 0, 1, 1], viewer='v'))
                live.publish(room, dict(peer='p', key='k', p=[0, 0], w=1, c=0))
                self.assertEqual(len(outbox.items), 34)  # 33 views, then the ink
                self.assertIn('key', json.loads(outbox.items[-1]))
                self.assertFalse(stalled)
                for _ in range(31):
                    live.publish(room, dict(peer='p', key='k', p=[0, 0], w=1, c=0))
                self.assertEqual((len(outbox.items), len(stalled)), (64, 1))

        asyncio.run(flood())

    def test_dropped_while_joining_stays_out(self):
        async def race():
            room = str(self.note), 'v1'
            for leave_first in True, False:
                ws = live.Live()
                ws.room, ws.peer, ws.outbox = room, 'p', live.Outbox(lambda: None)
                if leave_first:  # dropped while join() waited for the save lock
                    ws.leave()
                live.join(room, ws, ws.outbox, str(self.note), 'v1')
                ws.leave()
                self.assertNotIn(room, live.rooms)

        asyncio.run(race())

    def test_crowded_room_welcomes_newcomers(self):
        async def join_crowd():
            stalled = []
            outbox = live.Outbox(lambda: stalled.append(True))
            room, newcomer = ('note', 'v1'), object()
            crowd = {object(): dict(peer=str(n), view=[n, 0, 1, 1], viewer=f'v{n}') for n in range(100)}
            with patch.dict(live.rooms, {room: {newcomer: outbox}}), patch.dict(live.views, {room: crowd}):
                message = dict(peer='new', view=[0, 0, 1, 1], viewer='new')
                self.assertTrue(live.remember(room, newcomer, outbox, message, None))
            self.assertFalse(stalled)
            self.assertEqual(len(outbox.items), 33)  # the rest arrive as those viewers move

        asyncio.run(join_crowd())

    def test_origin_and_generation(self):
        with self.assertRaises(InvalidStatus) as rejected:
            connect(self.url + 'v1', origin='https://other.invalid')
        self.assertEqual(rejected.exception.response.status_code, 403)
        stale = self.join('v0')
        with self.assertRaises(ConnectionClosedError):
            stale.recv(2)
        self.assertEqual((stale.close_code, stale.close_reason), (1008, 'replaced'))  # live.ts matches both
