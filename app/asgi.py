"""The ASGI application: Django for HTTP, a Channels consumer for the live WebSocket."""

import os
import re

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'settings')

from channels.routing import ProtocolTypeRouter, URLRouter  # noqa: E402
from django.core.asgi import get_asgi_application  # noqa: E402
from django.urls import re_path  # noqa: E402

django_app = get_asgi_application()

import live  # noqa: E402
import views  # noqa: E402
from storage import ID  # noqa: E402

# The largest body each write accepts. The views check the same limits and give the reason.
LIMITS = [
    ('POST', re.compile(r'/api/notes'), views.MAX_UPLOAD),
    ('POST', re.compile(r'/api/notes/blank'), views.MAX_NAME),
    ('POST', re.compile(rf'/api/notes/{ID}/pdf'), views.MAX_PDF),
    ('PUT', re.compile(rf'/api/notes/{ID}/edits'), views.MAX_EDITS),
    ('PUT', re.compile(r'/api/library'), views.MAX_LIBRARY),
    ('PATCH', re.compile(rf'/api/notes/{ID}'), views.MAX_NAME),
]


def body_limit(method, path):
    return next((limit for m, pattern, limit in LIMITS if m == method and pattern.fullmatch(path)), 0)


def limit_bodies(app):
    """Django reads the whole body before a view runs. A body over its route's limit, of unknown length, or
    without the write header is never read. The view sees it empty and answers 403, 411 or 413 from the headers,
    and the connection closes."""

    async def guarded(scope, receive, send):
        if scope['type'] == 'http':
            headers = dict(scope['headers'])
            limit = body_limit(scope['method'], scope['path']) if headers.get(b'x-concepts-action') == b'1' else 0
            length = headers.get(b'content-length', b'' if b'transfer-encoding' in headers else b'0')
            # Ignore leading zeros but bound the conversion even for thousands of digits.
            digits = length.lstrip(b'0') or b'0'
            if not length.isdigit() or len(digits) > len(str(limit)) or int(digits) > limit:
                receive, send = unread(receive), closing(send)
        await app(scope, receive, send)

    return guarded


def closing(send):
    """Close the connection after the answer instead of receiving the rest of a body nobody reads."""

    async def wrapped(message):
        if message['type'] == 'http.response.start':
            message = dict(message, headers=[*message.get('headers', []), (b'connection', b'close')])
        await send(message)

    return wrapped


def unread(receive):
    started = False

    async def empty():
        nonlocal started
        if not started:
            started = True
            return dict(type='http.request', body=b'', more_body=False)
        while (message := await receive())['type'] == 'http.request':
            pass  # the client is still sending what nobody will read
        return message

    return empty


application = ProtocolTypeRouter(
    {
        'http': limit_bodies(django_app),
        # Accounts would wrap this in channels.auth.AuthMiddlewareStack, which gives the consumer scope['user'].
        'websocket': URLRouter([re_path(rf'^n/(?P<ident>{ID})/live$', live.Live.as_asgi())]),
    }
)
