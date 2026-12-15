"""One in-memory room per note generation. Only HTTP saves publish revisions.

Viewers also share where they are looking, so others can follow them. Each socket's latest view is kept and
sent to newcomers. Views only go to sockets that sent one, since older viewers don't understand them.

Rooms live in this process's memory, so the server must run as one process (server.py). Sockets are served on
the event loop; saves publish from request threads, so every table here is guarded by `lock` and each socket's
outbox hands messages over to the loop."""

import asyncio
import json
import math
import os
import threading
import uuid
from collections import deque
from contextlib import suppress
from urllib.parse import parse_qs

from asgiref.sync import sync_to_async
from channels.consumer import get_handler_name
from channels.generic.websocket import AsyncWebsocketConsumer
from django.conf import settings
from django.http.request import split_domain_port, validate_host

import storage
from edits import read_edits, valid_id

rooms = {}  # room -> {socket: Outbox}
views = {}  # room -> {socket: latest view message}
secrets = {}  # socket -> the secret its page sent with its views. Never relayed.
superseded = set()  # old sockets of pages that reconnected
lock = threading.Lock()
OUTBOX = 64  # messages waiting for one socket before it counts as stalled


class Outbox:
    """Messages waiting for one socket. Filled from any thread, sent from the socket's event loop."""

    def __init__(self, stalled):
        self.loop = asyncio.get_running_loop()
        self.items = deque()
        self.ready = asyncio.Event()
        self.stalled = stalled

    def put(self, data, view=False):
        try:
            here = asyncio.get_running_loop() is self.loop
        except RuntimeError:
            here = False
        if here:
            self.add(data, view)
            return
        try:
            self.loop.call_soon_threadsafe(self.add, data, view)
        except RuntimeError:
            pass  # The server has stopped.

    def add(self, data, view):
        # A view is replaced by the next one. Drop it rather than crowd out ink or disconnect a slow reader.
        if view and len(self.items) > OUTBOX // 2:
            return
        if len(self.items) >= OUTBOX:
            # A stalled reader must never hold up saves. Reconnect catches up.
            self.stalled()
            return
        self.items.append(data)
        self.ready.set()

    async def drain(self, send):
        while True:
            await self.ready.wait()
            self.ready.clear()
            while self.items:
                await send(self.items.popleft())


def publish(room, message, sender=None):
    data = json.dumps(message)
    with lock:
        audience = views.get(room, {}) if 'view' in message else rooms.get(room, {})
        for peer in list(audience):
            outbox = rooms.get(room, {}).get(peer)
            if peer is not sender and outbox is not None:
                outbox.put(data, 'view' in message)


def finite(values):
    return all(type(x) in (int, float) and math.isfinite(x) and abs(x) <= 1e10 for x in values)


def look(data, peer):
    view, viewer, name, follow = data['view'], data['viewer'], data.get('name', ''), data.get('follow')
    secret = data.get('secret')
    if (
        not isinstance(view, list)
        or len(view) != 4
        or not finite(view)
        or view[2] <= 0
        or view[3] <= 0
        or not valid_id(viewer)
        or not isinstance(name, str)
        or len(name) > 40
        or (follow is not None and not valid_id(follow))
        or (secret is not None and not valid_id(secret))
    ):
        raise ValueError
    return dict(peer=peer, view=view, viewer=viewer, name=name, follow=follow, secret=secret)


def remember(room, ws, outbox, message, secret):
    """Keep a socket's latest view. Its first one also brings it everyone else's.

    A socket keeps the viewer id it first sent, so it can't steer another viewer's followers.
    A page that reconnects before the server notices its old connection drop sends the same secret and
    takes its id back. Returns False when another page holds the id, as a duplicated tab does."""
    with lock:
        seen = views.setdefault(room, {})
        if ws in superseded or (ws in seen and seen[ws]['viewer'] != message['viewer']):
            raise ValueError
        if ws not in seen:
            holder = next((other for other, m in seen.items() if m['viewer'] == message['viewer']), None)
            if holder is not None and (secret is None or secrets.get(holder) != secret):
                outbox.put(json.dumps(dict(taken=message['viewer'])))
                return False
            if holder is not None:
                # Only the newest connection owns the id. The old one goes, and others hear it left.
                del seen[holder]
                rooms[room].pop(holder, None)
                superseded.add(holder)
                holder.drop('superseded')
            for other in seen.values():
                outbox.put(json.dumps(other), view=True)  # past the view limit, the rest arrive as they move
        seen[ws] = message
        secrets[ws] = secret
    return True


def preview(raw, peer):
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
    if 'view' in data:
        return look(data, peer)
    key = data['key']
    if not isinstance(key, str) or len(key) > 80:
        raise ValueError
    message = dict(peer=peer, key=key)
    if 'layer' in data:
        if not valid_id(data['layer']):
            raise ValueError
        message['layer'] = data['layer']
    if data.get('cancel'):
        return dict(message, cancel=True)
    p, w, c = data['p'], data['w'], data['c']
    if (
        not isinstance(p, list)
        or not 2 <= len(p) <= 512
        or len(p) % 2
        or not finite(p)
        or type(w) not in (float, int)
        or not 0 < w <= 10000
        or type(c) is not int
        or not 0 <= c <= 0xFFFFFFFF
    ):
        raise ValueError
    return dict(message, p=p, w=w, c=c)


def join(room, ws, outbox, target, generation):
    """Subscribe and take the initial revision under the save lock, so a PUT between page load and connection
    can't go unnoticed. Runs in a thread: the lock is held while uploads install. False if the drawing changed."""
    with storage.edits_lock:
        with open(f'{target}/notes.json') as f:
            meta = json.load(f)
        if generation != meta.get('generation', meta.get('fingerprint')):
            return False
        rev = read_edits(target).get('rev', 0)
        with lock:
            if not ws.left:  # a socket dropped while it waited stays out
                outbox.put(json.dumps(dict(rev=rev)))
                rooms.setdefault(room, {})[ws] = outbox
                ws.joined = True
    return True


class Live(AsyncWebsocketConsumer):
    """/n/<id>/live?drawing=<generation>: ink previews, views and saved revisions for everyone on one drawing."""

    room = None
    writer = None
    closing = False  # nothing it sends counts any more
    joined = False
    left = False

    async def dispatch(self, message):
        # Channels closes stale database connections in a thread around every frame. There is no database.
        await getattr(self, get_handler_name(message))(message)

    async def refuse(self, status, error):
        if 'websocket.http.response' not in self.scope.get('extensions', {}):
            return await self.close()
        body = json.dumps(dict(error=error)).encode()
        headers = [(b'content-type', b'application/json'), (b'content-length', str(len(body)).encode())]
        await self.base_send(dict(type='websocket.http.response.start', status=status, headers=headers))
        await self.base_send(dict(type='websocket.http.response.body', body=body))

    async def connect(self):
        headers = dict(self.scope['headers'])
        host = headers.get(b'host', b'').decode('latin1')
        if not host or headers.get(b'origin', b'').decode('latin1') not in (f'https://{host}', f'http://{host}'):
            return await self.refuse(403, 'Invalid origin.')
        if not validate_host(split_domain_port(host)[0], settings.ALLOWED_HOSTS):
            return await self.refuse(400, 'Bad request.')
        target = f'{storage.NOTES}/{self.scope["url_route"]["kwargs"]["ident"]}'
        if not os.path.isdir(target):
            return await self.refuse(404, 'This note doesn’t exist.')
        generation = parse_qs(self.scope['query_string'].decode('latin1')).get('drawing', [''])[0]
        await self.accept()
        self.peer = uuid.uuid4().hex
        self.outbox = Outbox(lambda: self.drop('stalled'))
        self.writer = asyncio.create_task(self.outbox.drain(self.send_text))
        # Set before joining, so a drop while join() waits for the lock still knows which room to leave.
        self.room = target, generation
        try:
            joined = await sync_to_async(join, thread_sensitive=False)(self.room, self, self.outbox, target, generation)
        except FileNotFoundError:
            return self.drop('deleted')
        if not joined:
            return self.drop('replaced')

    async def send_text(self, data):
        with suppress(RuntimeError, OSError):  # the client went first; disconnect() cleans up
            await self.send(text_data=data)

    async def receive(self, text_data=None, bytes_data=None):
        if self.closing:
            return
        try:
            message = preview(text_data if text_data is not None else bytes_data, self.peer)
            if 'view' not in message or remember(self.room, self, self.outbox, message, message.pop('secret')):
                publish(self.room, message, self)
        except (ValueError, KeyError, TypeError, RecursionError, OverflowError):
            self.drop('Invalid ink')

    def drop(self, reason):
        """Stop listening now, then leave the room and close with 1008. Callers may hold `lock`, so the rest
        waits for the next turn of the event loop."""
        if self.closing:
            return
        self.closing = True
        self.closer = asyncio.get_running_loop().create_task(self.shut(reason))

    async def shut(self, reason):
        self.leave()
        with suppress(RuntimeError, OSError):  # the client went first
            await self.close(1008, reason)

    def leave(self):
        with lock:
            if self.left:
                return
            self.left = True  # under the lock, so join() can't add this socket afterwards
            secrets.pop(self, None)
            superseded.discard(self)
            for table in rooms, views:
                if self.room in table:
                    table[self.room].pop(self, None)
                    if not table[self.room]:
                        del table[self.room]
        if self.writer:
            self.writer.cancel()
        if self.joined:  # others saw it arrive, so they hear it go
            publish(self.room, dict(peer=self.peer, left=True))

    async def disconnect(self, code):
        self.leave()
