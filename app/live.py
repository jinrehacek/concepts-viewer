"""One in-memory room per note generation. Only HTTP saves publish revisions.

Viewers also share where they are looking, so others can follow them. Each socket's latest view is kept and
sent to newcomers. Views only go to sockets that sent one, since older viewers don't understand them."""

import json
import math
import queue
import socket
import threading
import uuid
from urllib.parse import parse_qs, urlsplit

from websockets.exceptions import ConnectionClosed
from websockets.server import ServerProtocol
from websockets.sync.connection import Connection

from edits import read_edits, valid_id
from storage import edits_lock

rooms = {}
views = {}  # room -> {socket: latest view message}
secrets = {}  # socket -> the secret its page sent with its views. Never relayed.
superseded = set()  # old sockets of pages that reconnected
lock = threading.Lock()


def publish(room, message, sender=None):
    data = json.dumps(message)
    with lock:
        audience = views.get(room, {}) if 'view' in message else rooms.get(room, {})
        for peer in list(audience):
            outbox = rooms.get(room, {}).get(peer)
            if peer is sender or outbox is None:
                continue
            # A view is replaced by the next one. Drop it rather than crowd out ink or disconnect a slow reader.
            if 'view' in message and outbox.qsize() > outbox.maxsize // 2:
                continue
            try:
                outbox.put_nowait(data)
            except queue.Full:
                # A stalled reader must never hold up saves. Reconnect catches up.
                try:
                    peer.socket.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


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
                try:
                    outbox.put_nowait(json.dumps(dict(taken=message['viewer'])))
                except queue.Full:
                    pass
                return False
            if holder is not None:
                # Only the newest connection owns the id. The old one goes, and others hear it left.
                del seen[holder]
                rooms[room].pop(holder, None)
                superseded.add(holder)
                try:
                    holder.socket.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            try:
                for other in seen.values():
                    outbox.put_nowait(json.dumps(other))
            except queue.Full:
                pass  # The rest arrive as those viewers move.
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


def write_messages(ws, outbox):
    try:
        while (message := outbox.get()) is not None:
            ws.send(message)
    except ConnectionClosed:
        pass


def connect(handler, target):
    handler.close_connection = True
    host = handler.headers.get('Host')
    if not host or handler.headers.get('Origin') not in (f'https://{host}', f'http://{host}'):
        return handler.json(403, dict(error='Invalid origin.'))
    generation = parse_qs(urlsplit(handler.path).query).get('drawing', [''])[0]
    room = target, generation
    # BaseHTTPRequestHandler has already consumed the opening request.
    protocol = ServerProtocol(max_size=16384)
    headers = b''.join(f'{k}: {v}\r\n'.encode('latin1') for k, v in handler.headers.raw_items())
    protocol.receive_data(handler.raw_requestline + headers + b'\r\n')
    events = protocol.events_received()
    if not events:
        return handler.json(400, dict(error='Invalid handshake.'))
    response = protocol.accept(events[0])
    protocol.send_response(response)
    for chunk in protocol.data_to_send():
        handler.connection.sendall(chunk)
    if response.status_code != 101:
        return

    peer = uuid.uuid4().hex
    outbox = queue.Queue(maxsize=64)
    with Connection(handler.connection, protocol, close_timeout=2) as ws:
        ws.start_keepalive()
        threading.Thread(target=write_messages, args=(ws, outbox), daemon=True).start()
        try:
            # Subscribe and take the initial revision under the save lock so a
            # PUT between page load and connection cannot go unnoticed.
            with edits_lock:
                with open(f'{target}/notes.json') as f:
                    meta = json.load(f)
                current = meta.get('generation', meta.get('fingerprint'))
                if generation == current:
                    rev = read_edits(target).get('rev', 0)
                    with lock:
                        outbox.put_nowait(json.dumps(dict(rev=rev)))
                        rooms.setdefault(room, {})[ws] = outbox
            if generation != current:
                ws.close(1008, 'replaced')
                return
            for raw in ws:
                message = preview(raw, peer)
                if 'view' not in message or remember(room, ws, outbox, message, message.pop('secret')):
                    publish(room, message, ws)
        except (ValueError, KeyError, TypeError, RecursionError, OverflowError):
            ws.close(1008, 'Invalid ink')
        except (ConnectionClosed, FileNotFoundError):
            pass
        finally:
            with lock:
                secrets.pop(ws, None)
                superseded.discard(ws)
                for table in rooms, views:
                    if room in table:
                        table[room].pop(ws, None)
                        if not table[room]:
                            del table[room]
            publish(room, dict(peer=peer, left=True))
            try:
                outbox.put_nowait(None)
            except queue.Full:
                pass
