"""One in-memory room per note generation. Only HTTP saves publish revisions."""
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
lock = threading.Lock()


def publish(room, message, sender=None):
    data = json.dumps(message)
    with lock:
        for peer, outbox in rooms.get(room, {}).items():
            if peer is sender:
                continue
            try:
                outbox.put_nowait(data)
            except queue.Full:
                # A stalled reader must never hold up saves. Reconnect catches up.
                try:
                    peer.socket.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


def preview(raw, peer):
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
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
    if (not isinstance(p, list) or not 2 <= len(p) <= 512 or len(p) % 2
            or any(type(x) not in (int, float) or not math.isfinite(x) or abs(x) > 1e10 for x in p)
            or type(w) not in (float, int) or not 0 < w <= 10000
            or type(c) is not int or not 0 <= c <= 0xffffffff):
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
                publish(room, preview(raw, peer), ws)
        except (ValueError, KeyError, TypeError, RecursionError, OverflowError):
            ws.close(1008, 'Invalid ink')
        except (ConnectionClosed, FileNotFoundError):
            pass
        finally:
            with lock:
                if room in rooms:
                    rooms[room].pop(ws, None)
                    if not rooms[room]:
                        del rooms[room]
            publish(room, dict(peer=peer, left=True))
            try:
                outbox.put_nowait(None)
            except queue.Full:
                pass
