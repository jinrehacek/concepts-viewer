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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote

import canvases
import concepts
import exporter
import live
import preview
from edits import Conflict, clean_edits, read_edits, save_edits
from storage import (
    ARCHIVE,
    ID,
    LIBRARY,
    NOTES,
    TMP,
    build_lock,
    clean_library,
    edits_lock,
    initialize,
    install,
    library,
    pick_id,
    stamp,
    write_json,
)

PALETTE = os.getenv('SHOW_PALETTE') == '1'
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')
# The notes list's footer links back to this server's index page. Unset, as on the public instance, it has no footer.
HOME_LINK = os.environ.get('HOME_LINK', '')
MAX_UPLOAD = int(os.environ.get('MAX_UPLOAD_BYTES', 2 * 2**30))
MAX_EDITS = 64 * 2**20
MAX_PDF = 256 * 2**20
CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'"
)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'concepts-viewer'
    sys_version = ''
    unread_body = False

    def log_message(self, fmt, *args):
        print(f'{self.address_string()} {fmt % args}', flush=True)

    def reply(self, status, body=b'', ctype='application/json', extra=()):
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Robots-Tag', 'noindex, nofollow')
        self.send_header('Content-Security-Policy', CSP)
        for k, v in extra:
            self.send_header(k, v)
        if self.unread_body:
            # The rest of the request would otherwise be parsed as the next one on this connection.
            self.close_connection = True
            self.send_header('Connection', 'close')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def json(self, status, obj):
        self.reply(status, json.dumps(obj).encode())

    def page(self, name):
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
        self.reply(200, body, 'text/html; charset=utf-8', [('Cache-Control', 'no-cache')])

    def file(self, path, ctype=None):
        """Serve a stored file with revalidation, so a re-upload shows up straight away."""
        try:
            st = os.stat(path)
        except OSError:
            return self.json(404, dict(error='Not found.'))
        accepts_gzip = path.endswith('notes.bin') and 'gzip' in self.headers.get('Accept-Encoding', '')
        encoding = ()
        if accepts_gzip and os.path.exists(path + '.gz'):
            path += '.gz'
            st = os.stat(path)
            encoding = (('Content-Encoding', 'gzip'),)
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        headers = (('ETag', etag), ('Cache-Control', 'no-cache'), ('Vary', 'Accept-Encoding')) + encoding
        if self.headers.get('If-None-Match') == etag:
            self.send_response(304)
            self.send_header('ETag', etag)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        with open(path, 'rb') as f:
            self.reply(200, f.read(), ctype or mimetypes.guess_type(path)[0] or 'application/octet-stream', headers)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/':
            return self.page('home.html')
        if path == '/archive/':
            return self.page('archive.html')
        if path == '/api/archive':
            return self.json(200, library(ARCHIVE))
        if re.fullmatch(r'/static/(?:viewer/)?[a-z-]+\.(?:js|css)', path):
            return self.file(STATIC + path[7:])
        if path in ('/favicon.svg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png') or (
            PALETTE and path == '/palette.png'
        ):
            return self.file(f'{STATIC}{path}')
        # The service worker lives at the root so its scope covers every page. See docs/offline.md.
        if path == '/sw.js':
            return self.file(f'{STATIC}/sw.js', 'text/javascript')
        if path == '/manifest.webmanifest':
            return self.file(f'{STATIC}/manifest.webmanifest', 'application/manifest+json')
        if path == '/healthz':
            return self.json(200, dict(ok=True))
        if path == '/api/notes':
            return self.json(200, library())
        if path == '/api/library':
            if not os.path.exists(LIBRARY):
                return self.json(200, dict(order=[], folders={}))
            return self.file(LIBRARY, 'application/json')
        archived = path.startswith('/archive/')
        prefix = 'archive' if archived else 'n'
        m = re.fullmatch(rf'/{prefix}/({ID})(/.*)?', path)
        if not m:
            return self.json(404, dict(error='Not found.'))
        ident, rest = m.group(1), m.group(2)
        base = f'{ARCHIVE if archived else NOTES}/{ident}'
        if not os.path.isdir(base):
            return self.json(404, dict(error='This note doesn’t exist.'))
        if rest is None:
            return self.reply(308, extra=[('Location', f'/{prefix}/{ident}/')])
        if rest == '/':
            return self.page('viewer.html')
        if rest == '/notes.json':
            return self.file(f'{base}/notes.json', 'application/json')
        if rest == '/profile.json':
            if not os.path.exists(f'{base}/profile.json'):
                return self.json(200, {})
            return self.file(f'{base}/profile.json', 'application/json')
        if rest == '/live' and not archived and self.command == 'GET':
            return live.connect(self, base)
        if rest == '/edits.json':
            with edits_lock:
                with open(f'{base}/notes.json') as f:
                    meta = json.load(f)
                state = read_edits(base)
            self.reply(
                200,
                json.dumps(state).encode(),
                extra=[
                    ('X-Concepts-Drawing', meta.get('generation', meta.get('fingerprint', ''))),
                    ('Cache-Control', 'no-store'),
                ],
            )
            return
        if rest == '/preview.png' and not archived:
            try:
                body = preview.cover(base)
            except (OSError, ValueError, OverflowError):
                return self.json(404, dict(error='Preview unavailable.'))
            return self.reply(200, body, 'image/png', [('Cache-Control', 'no-cache')])
        if rest == '/notes.bin':
            return self.file(f'{base}/notes.bin', 'application/octet-stream')
        img = re.fullmatch(r'/images/([0-9a-f-]{36}\.(?:png|jpg|jpeg|webp|gif))', rest)
        if img:
            return self.file(f'{base}/images/{img.group(1)}')
        return self.json(404, dict(error='Not found.'))

    def guarded(self):
        # A custom header can't be sent cross-site without a preflight, which this server refuses.
        if self.headers.get('X-Concepts-Action') != '1':
            self.json(403, dict(error='Missing request header.'))
            return False
        return True

    def read_body(self, limit, too_big):
        """The request body, or None after answering 411 or 413 from the headers alone."""
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Size is missing.'))
        if size < 0:
            return self.json(411, dict(error='Size is missing.'))
        if size > limit:
            return self.json(413, dict(error=too_big))
        body = self.rfile.read(size)
        self.unread_body = False
        return body

    def post_blank(self):
        body = self.read_body(4096, 'That name is too long.')
        if body is None:
            return
        try:
            title = json.loads(body)['title']
        except (ValueError, TypeError, KeyError):
            return self.json(400, dict(error='That name couldn’t be read.'))
        try:
            self.json(201, canvases.create_blank(title))
        except canvases.CanvasError as e:
            self.json(400, dict(error=str(e)))

    def post_pdf(self, ident, query):
        if not os.path.isdir(f'{NOTES}/{ident}'):
            return self.json(404, dict(error='This note doesn’t exist.'))
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Size is missing.'))
        if size < 0:
            return self.json(411, dict(error='Size is missing.'))
        if size > MAX_PDF:
            return self.json(413, dict(error=f'That PDF is over the {MAX_PDF // 2**20} MB limit.'))
        arg = {k: v[-1] for k, v in parse_qs(query).items()}
        with tempfile.NamedTemporaryFile(dir=TMP, suffix='.pdf') as f:
            left = size
            while left:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    return self.json(400, dict(error='The upload was cut off. Try again.'))
                f.write(chunk)
                left -= len(chunk)
            self.unread_body = False
            f.flush()
            try:
                if arg.get('inspect') == '1':
                    return self.json(200, canvases.inspect_pdf(f.name))
                placed = canvases.place_pdf(
                    ident, f.name, arg.get('pages', ''), arg.get('x'), arg.get('y'), arg.get('gap'), arg.get('dir')
                )
            except canvases.CanvasError as e:
                return self.json(422, dict(error=str(e)))
            except Exception:
                traceback.print_exc()
                return self.json(500, dict(error='Something went wrong reading this PDF.'))
        self.json(200, placed)

    def do_POST(self):
        self.unread_body = True
        path, _, query = self.path.partition('?')
        pdf = re.fullmatch(rf'/api/notes/({ID})/pdf', path)
        if path == '/api/notes/blank' or pdf:
            if not self.guarded():
                return
            return self.post_pdf(pdf.group(1), query) if pdf else self.post_blank()
        if self.path != '/api/notes':
            return self.json(404, dict(error='Not found.'))
        if not self.guarded():
            return
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Upload size is missing.'))
        if size > MAX_UPLOAD:
            return self.json(413, dict(error=f'That file is over the {MAX_UPLOAD // 2**30} GB limit.'))
        title = (
            re.sub(
                r'\.concepts?$', '', os.path.basename(unquote(self.headers.get('X-Filename', 'Notes'))), flags=re.I
            ).strip()[:120]
            or 'Notes'
        )
        work = tempfile.mkdtemp(dir=TMP)
        try:
            with open(f'{work}/upload', 'wb') as f:
                left = size
                while left:
                    chunk = self.rfile.read(min(1 << 20, left))
                    if not chunk:
                        return self.json(400, dict(error='The upload was cut off. Try again.'))
                    f.write(chunk)
                    left -= len(chunk)
            self.unread_body = False
            started = time.perf_counter()
            with build_lock:
                ident = pick_id(exporter.export(f'{work}/upload', title, f'{work}/note'), title)
                stamp(f'{work}/note', ident, title)
                target = f'{NOTES}/{ident}'
                os.rename(f'{work}/upload', f'{work}/note/source.concepts')
                install(ident, f'{work}/note')
            print(f'built {ident} in {time.perf_counter() - started:.2f}s', flush=True)
            with open(f'{target}/notes.json') as f:
                meta = json.load(f)
            self.json(201, dict(id=ident, url=f'/n/{ident}/', title=meta['title'], stats=meta['stats']))
        except concepts.ConceptsError as e:
            self.json(422, dict(error=str(e)))
        except Exception:
            traceback.print_exc()
            self.json(500, dict(error='Something went wrong reading this file.'))
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def do_PUT(self):
        """Store moved strokes beside the note, or the notes list layout. The note's own data is never rewritten."""
        self.unread_body = True
        if self.path == '/api/library':
            return self.put_library()
        m = re.fullmatch(rf'/api/notes/({ID})/edits', self.path)
        if not m:
            return self.json(404, dict(error='Not found.'))
        if not self.guarded():
            return
        target = f'{NOTES}/{m.group(1)}'
        if not os.path.isdir(target):
            return self.json(404, dict(error='This note doesn’t exist.'))
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Size is missing.'))
        if size > MAX_EDITS:
            return self.json(413, dict(error='Too many moves to save.'))
        body = self.rfile.read(size)
        self.unread_body = False
        try:
            clean = clean_edits(json.loads(body))
            base_rev = self.headers.get('X-Edits-Rev')
            base_rev = None if base_rev is None else int(base_rev)
        except (ValueError, TypeError, AttributeError, KeyError, IndexError):
            return self.json(400, dict(error='Those moves couldn’t be read.'))
        # Edits point at stroke numbers, so a save made against an earlier upload of a changed drawing would land
        # on the wrong strokes.
        drawing = self.headers.get('X-Concepts-Drawing')
        try:
            rev, merged = save_edits(target, clean, base_rev, drawing, self.headers.get('X-Edits-Continuation') == '1')
        except Conflict as exc:
            return self.json(409, dict(error=str(exc)))
        except FileNotFoundError:
            return self.json(404, dict(error='This note doesn’t exist.'))
        live.publish((target, drawing), dict(rev=rev))
        self.json(200, dict(ok=True, rev=rev, merged=merged))

    def put_library(self):
        if not self.guarded():
            return
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Size is missing.'))
        if size > 4 * 2**20:
            return self.json(413, dict(error='Too many folders to save.'))
        body = self.rfile.read(size)
        self.unread_body = False
        try:
            clean = clean_library(json.loads(body))
        except (ValueError, TypeError, AttributeError):
            return self.json(400, dict(error='That layout couldn’t be read.'))
        write_json(LIBRARY, clean)
        self.json(200, dict(ok=True))

    def do_PATCH(self):
        """Rename a note."""
        self.unread_body = True
        m = re.fullmatch(rf'/api/notes/({ID})', self.path)
        if not m:
            return self.json(404, dict(error='Not found.'))
        if not self.guarded():
            return
        target = f'{NOTES}/{m.group(1)}'
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.json(411, dict(error='Size is missing.'))
        if size > 4096:
            return self.json(413, dict(error='That name is too long.'))
        body = self.rfile.read(size)
        self.unread_body = False
        try:
            title = ' '.join(str(json.loads(body)['title']).split())[:120]
        except (ValueError, TypeError, KeyError):
            return self.json(400, dict(error='That name couldn’t be read.'))
        if not title:
            return self.json(400, dict(error='The name can’t be empty.'))
        with build_lock:
            if not os.path.isdir(target):
                return self.json(404, dict(error='This note doesn’t exist.'))
            with open(f'{target}/notes.json') as f:
                meta = json.load(f)
            meta.update(title=title, renamed=True)
            write_json(f'{target}/notes.json', meta)
        self.json(200, dict(ok=True, title=title))

    def do_DELETE(self):
        m = re.fullmatch(rf'/api/notes/({ID})', self.path)
        if not m:
            return self.json(404, dict(error='Not found.'))
        if not self.guarded():
            return
        target = f'{NOTES}/{m.group(1)}'
        if not os.path.isdir(target):
            return self.json(404, dict(error='This note doesn’t exist.'))
        with build_lock, edits_lock:
            shutil.rmtree(target)
        self.json(200, dict(ok=True))


if __name__ == '__main__':
    initialize()
    ThreadingHTTPServer(('0.0.0.0', int(os.environ.get('PORT', 8000))), Handler).serve_forever()
