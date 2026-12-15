"""HTTP interface for the notes library and viewer."""

import html
import json
import mimetypes
import os
import re
import shutil
import tempfile
import time
import traceback
from functools import wraps
from urllib.parse import unquote

from django.http import HttpResponse

import canvases
import concepts
import exporter
import live
import preview
import storage
from edits import Conflict, clean_edits, read_edits, save_edits
from storage import build_lock, clean_library, edits_lock, install, library, pick_id, stamp, write_json

PALETTE = os.getenv('SHOW_PALETTE') == '1'
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')
# The notes list's footer links back to this server's index page. Unset, as on the public instance, it has no footer.
HOME_LINK = os.environ.get('HOME_LINK', '')
MAX_UPLOAD = int(os.environ.get('MAX_UPLOAD_BYTES', 2 * 2**30))
MAX_EDITS = 64 * 2**20
MAX_LIBRARY = 4 * 2**20
MAX_NAME = 4096
MAX_PDF = 256 * 2**20


def noindex(get_response):
    def middleware(request):
        response = get_response(request)
        response['X-Robots-Tag'] = 'noindex, nofollow'
        return response

    return middleware


def known_host(get_response):
    """Answer only to ALLOWED_HOSTS. Django checks the Host header only when something reads it.
    The container's healthcheck asks for 127.0.0.1, so /healthz is exempt."""

    def middleware(request):
        if request.path != '/healthz':
            request.get_host()  # raises DisallowedHost, which Django turns into a 400
        return get_response(request)

    return middleware


def reply(status, body=b'', ctype='application/json', headers=()):
    response = HttpResponse(body, status=status, content_type=ctype)
    response['Content-Length'] = str(len(body))
    for k, v in headers:
        response[k] = v
    return response


def answer(status, obj, headers=()):
    return reply(status, json.dumps(obj).encode(), headers=headers)


def not_found(request=None, exception=None):
    return answer(404, dict(error='Not found.'))


def bad_request(request=None, exception=None):
    return answer(400, dict(error='Bad request.'))


def server_error(request=None):
    return answer(500, dict(error='Something went wrong.'))


def allow(*methods):
    """Other methods get the same 404 as an unknown path, as before. GET allows HEAD."""
    if 'GET' in methods:
        methods += ('HEAD',)

    def decorate(view):
        @wraps(view)
        def wrapped(request, *args, **kwargs):
            if request.method not in methods:
                return not_found()
            return view(request, *args, **kwargs)

        return wrapped

    return decorate


def guarded(request):
    # A custom header can't be sent cross-site without a preflight, which this server refuses.
    return request.headers.get('X-Concepts-Action') == '1'


def forbidden():
    return answer(403, dict(error='Missing request header.'))


def content_length(request):
    try:
        return int(request.headers.get('Content-Length', ''))
    except ValueError:
        return None


def page(name):
    with open(f'{STATIC}/{name}', 'rb') as f:
        body = f.read()
    if name == 'home.html':
        if not PALETTE:
            body = re.sub(rb'<a [^>]*href="/palette.png".*?</a>', b'', body, flags=re.S)
        if HOME_LINK:
            label = re.sub(r'^https?://|/$', '', HOME_LINK)
            body = body.replace(b'{{home_link}}', html.escape(HOME_LINK).encode()).replace(
                b'{{home_label}}', html.escape(label).encode()
            )
        else:
            body = re.sub(rb'\s*<footer>.*?</footer>', b'', body, flags=re.S)
    return reply(200, body, 'text/html; charset=utf-8', [('Cache-Control', 'no-cache')])


def stored(request, path, ctype=None):
    """Serve a stored file with revalidation, so a re-upload shows up straight away."""
    try:
        st = os.stat(path)
    except OSError:
        return not_found()
    encoding = ()
    if path.endswith('notes.bin') and 'gzip' in request.headers.get('Accept-Encoding', ''):
        try:
            st = os.stat(path + '.gz')
            path += '.gz'
            encoding = (('Content-Encoding', 'gzip'),)
        except OSError:
            pass
    etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
    headers = (('ETag', etag), ('Cache-Control', 'no-cache'), ('Vary', 'Accept-Encoding')) + encoding
    if request.headers.get('If-None-Match') == etag:
        response = reply(304)
        response['ETag'] = etag
        del response['Content-Type']
        return response
    try:
        with open(path, 'rb') as f:
            body = f.read()
    except OSError:
        return not_found()
    return reply(200, body, ctype or mimetypes.guess_type(path)[0] or 'application/octet-stream', headers)


@allow('GET')
def home(request):
    return page('home.html')


@allow('GET')
def archive_page(request):
    return page('archive.html')


@allow('GET')
def archive_list(request):
    return answer(200, library(storage.ARCHIVE))


@allow('GET')
def static(request, name):
    return stored(request, f'{STATIC}/{name}')


@allow('GET')
def icon(request, name):
    if name == 'palette.png' and not PALETTE:
        return not_found()
    return stored(request, f'{STATIC}/{name}')


@allow('GET')
def pwa(request, name):
    if name == 'sw.js':
        return stored(request, f'{STATIC}/sw.js', 'text/javascript')
    return stored(request, f'{STATIC}/manifest.webmanifest', 'application/manifest+json')


@allow('POST')
def blank(request):
    if not guarded(request):
        return forbidden()
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Size is missing.'))
    if size > MAX_NAME:
        return answer(413, dict(error='That name is too long.'))
    try:
        title = json.loads(request.body)['title']
    except (ValueError, TypeError, KeyError):
        return answer(400, dict(error='That name couldn’t be read.'))
    try:
        return answer(201, canvases.create_blank(title))
    except canvases.CanvasError as e:
        return answer(400, dict(error=str(e)))


@allow('POST')
def pdf(request, ident):
    if not guarded(request):
        return forbidden()
    if not os.path.isdir(f'{storage.NOTES}/{ident}'):
        return answer(404, dict(error='This note doesn’t exist.'))
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Size is missing.'))
    if size > MAX_PDF:
        return answer(413, dict(error=f'That PDF is over the {MAX_PDF // 2**20} MB limit.'))
    arg = request.GET
    with tempfile.NamedTemporaryFile(dir=storage.TMP, suffix='.pdf') as f:
        shutil.copyfileobj(request, f, 1 << 20)
        if f.tell() != size:
            return answer(400, dict(error='The upload was cut off. Try again.'))
        f.flush()
        try:
            if arg.get('inspect') == '1':
                return answer(200, canvases.inspect_pdf(f.name))
            placed = canvases.place_pdf(
                ident, f.name, arg.get('pages', ''), arg.get('x'), arg.get('y'), arg.get('gap'), arg.get('dir')
            )
        except canvases.CanvasError as e:
            return answer(422, dict(error=str(e)))
    return answer(200, placed)


@allow('GET')
def healthz(request):
    return answer(200, dict(ok=True))


@allow('GET', 'POST')
def notes(request):
    if request.method == 'POST':
        return upload(request)
    return answer(200, library())


@allow('GET', 'PUT')
def layout(request):
    """The notes list's folders and order."""
    if request.method in ('GET', 'HEAD'):
        if not os.path.exists(storage.LIBRARY):
            return answer(200, dict(order=[], folders={}))
        return stored(request, storage.LIBRARY, 'application/json')
    if not guarded(request):
        return forbidden()
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Size is missing.'))
    if size > MAX_LIBRARY:
        return answer(413, dict(error='Too many folders to save.'))
    try:
        clean = clean_library(json.loads(request.body))
    except (ValueError, TypeError, AttributeError):
        return answer(400, dict(error='That layout couldn’t be read.'))
    write_json(storage.LIBRARY, clean)
    return answer(200, dict(ok=True))


def upload(request):
    if not guarded(request):
        return forbidden()
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Upload size is missing.'))
    if size > MAX_UPLOAD:
        return answer(413, dict(error=f'That file is over the {MAX_UPLOAD // 2**30} GB limit.'))
    title = (
        re.sub(
            r'\.concepts?$', '', os.path.basename(unquote(request.headers.get('X-Filename', 'Notes'))), flags=re.I
        ).strip()[:120]
        or 'Notes'
    )
    work = tempfile.mkdtemp(dir=storage.TMP)
    try:
        with open(f'{work}/upload', 'wb') as f:
            shutil.copyfileobj(request, f, 1 << 20)
            if f.tell() != size:
                return answer(400, dict(error='The upload was cut off. Try again.'))
        started = time.perf_counter()
        with build_lock:
            ident = pick_id(exporter.export(f'{work}/upload', title, f'{work}/note'), title)
            stamp(f'{work}/note', ident, title)
            target = f'{storage.NOTES}/{ident}'
            os.rename(f'{work}/upload', f'{work}/note/source.concepts')
            install(ident, f'{work}/note')
        print(f'built {ident} in {time.perf_counter() - started:.2f}s', flush=True)
        with open(f'{target}/notes.json') as f:
            meta = json.load(f)
        return answer(201, dict(id=ident, url=f'/n/{ident}/', title=meta['title'], stats=meta['stats']))
    except concepts.ConceptsError as e:
        return answer(422, dict(error=str(e)))
    except Exception:
        traceback.print_exc()
        return answer(500, dict(error='Something went wrong reading this file.'))
    finally:
        shutil.rmtree(work, ignore_errors=True)


@allow('PATCH', 'DELETE')
def note(request, ident):
    """Rename or delete a note."""
    if not guarded(request):
        return forbidden()
    target = f'{storage.NOTES}/{ident}'
    if request.method == 'DELETE':
        if not os.path.isdir(target):
            return answer(404, dict(error='This note doesn’t exist.'))
        with build_lock, edits_lock:
            shutil.rmtree(target)
        return answer(200, dict(ok=True))
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Size is missing.'))
    if size > MAX_NAME:
        return answer(413, dict(error='That name is too long.'))
    try:
        title = ' '.join(str(json.loads(request.body)['title']).split())[:120]
    except (ValueError, TypeError, KeyError):
        return answer(400, dict(error='That name couldn’t be read.'))
    if not title:
        return answer(400, dict(error='The name can’t be empty.'))
    with build_lock:
        if not os.path.isdir(target):
            return answer(404, dict(error='This note doesn’t exist.'))
        with open(f'{target}/notes.json') as f:
            meta = json.load(f)
        meta.update(title=title, renamed=True)
        write_json(f'{target}/notes.json', meta)
    return answer(200, dict(ok=True, title=title))


@allow('PUT')
def edits(request, ident):
    """Store moved strokes beside the note. The note's own data is never rewritten."""
    if not guarded(request):
        return forbidden()
    target = f'{storage.NOTES}/{ident}'
    if not os.path.isdir(target):
        return answer(404, dict(error='This note doesn’t exist.'))
    size = content_length(request)
    if size is None:
        return answer(411, dict(error='Size is missing.'))
    if size > MAX_EDITS:
        return answer(413, dict(error='Too many moves to save.'))
    try:
        clean = clean_edits(json.loads(request.body))
        base_rev = request.headers.get('X-Edits-Rev')
        base_rev = None if base_rev is None else int(base_rev)
    except (ValueError, TypeError, AttributeError, KeyError, IndexError):
        return answer(400, dict(error='Those moves couldn’t be read.'))
    # Edits point at stroke numbers, so a save made against an earlier upload of a changed drawing would land
    # on the wrong strokes.
    drawing = request.headers.get('X-Concepts-Drawing')
    try:
        rev, merged = save_edits(target, clean, base_rev, drawing, request.headers.get('X-Edits-Continuation') == '1')
    except Conflict as exc:
        return answer(409, dict(error=str(exc)))
    except FileNotFoundError:
        return answer(404, dict(error='This note doesn’t exist.'))
    live.publish((target, drawing), dict(rev=rev))
    return answer(200, dict(ok=True, rev=rev, merged=merged))


@allow('GET')
def note_file(request, kind, ident, rest=None):
    """A note's viewer page and the files it loads, for live notes (/n/) and archived ones (/archive/)."""
    base = f'{storage.ARCHIVE if kind == "archive" else storage.NOTES}/{ident}'
    if not os.path.isdir(base):
        return answer(404, dict(error='This note doesn’t exist.'))
    if rest is None:
        return reply(308, headers=[('Location', f'/{kind}/{ident}/')])
    if rest == '/':
        return page('viewer.html')
    if rest == '/notes.json':
        return stored(request, f'{base}/notes.json', 'application/json')
    if rest == '/profile.json':
        if not os.path.exists(f'{base}/profile.json'):
            return answer(200, {})
        return stored(request, f'{base}/profile.json', 'application/json')
    if rest == '/live' and kind == 'n':
        # The WebSocket itself goes to live.Live (asgi.py). A plain request lands here.
        return answer(426, dict(error='This address takes a WebSocket.'), headers=[('Upgrade', 'websocket')])
    if rest == '/edits.json':
        with edits_lock:
            try:
                with open(f'{base}/notes.json') as f:
                    meta = json.load(f)
            except FileNotFoundError:
                return answer(404, dict(error='This note doesn’t exist.'))
            state = read_edits(base)
        return answer(
            200,
            state,
            headers=[
                ('X-Concepts-Drawing', meta.get('generation', meta.get('fingerprint', ''))),
                ('Cache-Control', 'no-store'),
            ],
        )
    if rest == '/preview.png' and kind == 'n':
        try:
            body = preview.cover(base)
        except (OSError, ValueError, OverflowError):
            return answer(404, dict(error='Preview unavailable.'))
        return reply(200, body, 'image/png', [('Cache-Control', 'no-cache')])
    if rest == '/notes.bin':
        return stored(request, f'{base}/notes.bin', 'application/octet-stream')
    if re.fullmatch(r'/images/[0-9a-f-]{36}\.(?:png|jpg|jpeg|webp|gif)', rest):
        return stored(request, f'{base}{rest}')
    return not_found()
