"""Upload, store and serve Concepts notes. Listens on the tailnet only, behind Tailscale Serve."""
import json, mimetypes, os, re, shutil, tempfile, threading, time, traceback, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

import concepts

DATA = os.environ.get('DATA_DIR', '/data')
NOTES = f'{DATA}/notes'
TMP = f'{DATA}/tmp'
LIBRARY = f'{DATA}/library.json'  # folders and the order of the notes list
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')
MAX_UPLOAD = int(os.environ.get('MAX_UPLOAD_BYTES', 2 * 2**30))
MAX_EDITS = 64 * 2**20
ID = r'[0-9a-fA-F-]{32,36}'
CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'"
build_lock = threading.Lock()


def library():
    rows = []
    for ident in os.listdir(NOTES):
        try:
            with open(f'{NOTES}/{ident}/notes.json') as f:
                m = json.load(f)
            # The stored file keeps the upload time; notes.json changes on rename.
            src = f'{NOTES}/{ident}/source.concepts'
            uploaded = os.path.getmtime(src if os.path.exists(src) else f'{NOTES}/{ident}/notes.json')
            rows.append(dict(id=ident, title=m['title'], stats=m['stats'], uploaded=uploaded))
        except (OSError, ValueError, KeyError):
            continue
    return sorted(rows, key=lambda r: -r['uploaded'])


def same_drawing(a, b):
    """Edits refer to stroke positions, so they only carry over to the same drawing."""
    with open(f'{a}/notes.json') as f:
        old = json.load(f)
    with open(f'{b}/notes.json') as f:
        new = json.load(f)
    if old.get('fingerprint'):
        return old['fingerprint'] == new['fingerprint']
    return old['stats']['strokes'] == new['stats']['strokes'] and old['stats']['points'] == new['stats']['points']


def write_json(path, obj):
    tmp = f'{path}.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f, separators=(',', ':'))
    os.replace(tmp, path)


def install(ident, built, old):
    target = f'{NOTES}/{ident}'
    if os.path.isdir(target):
        if os.path.exists(f'{target}/edits.json') and same_drawing(target, built):
            shutil.copy(f'{target}/edits.json', f'{built}/edits.json')
        # The note's profile (heading colours, hand-tuned sections) is kept across uploads.
        if os.path.exists(f'{target}/profile.json'):
            shutil.copy(f'{target}/profile.json', f'{built}/profile.json')
        # A name given in the viewer outlives re-uploads of the file.
        with open(f'{target}/notes.json') as f:
            old_meta = json.load(f)
        if old_meta.get('renamed'):
            with open(f'{built}/notes.json') as f:
                meta = json.load(f)
            meta.update(title=old_meta['title'], renamed=True)
            write_json(f'{built}/notes.json', meta)
        os.rename(target, old)
    os.rename(built, target)


def source_key(name):
    return ' '.join(str(name).split()).casefold()


def stored_source(ident):
    """The file name a note was uploaded from. Notes from before this was recorded fall back to an unrenamed title."""
    with open(f'{NOTES}/{ident}/notes.json') as f:
        m = json.load(f)
    return m.get('source') or (None if m.get('renamed') else m['title'])


def pick_id(identifier, source):
    """Concepts keeps a drawing's identifier when it's duplicated, so the file name tells copies apart.
    The first file with an identifier keeps it as its id; a copy under another name gets an id of its own."""
    if not os.path.isdir(f'{NOTES}/{identifier}'):
        return identifier
    stored = stored_source(identifier)
    if stored is not None and source_key(stored) == source_key(source):
        return identifier
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f'{identifier}/{source_key(source)}'))


def stamp(built, ident, source):
    """Record the note's id and the file name it came from in its manifest."""
    with open(f'{built}/notes.json') as f:
        meta = json.load(f)
    meta['id'] = ident
    if source:
        meta['source'] = source
    write_json(f'{built}/notes.json', meta)


def upgrade_notes():
    """Rebuild notes written by an older version, from the file that was uploaded."""
    for ident in os.listdir(NOTES):
        base = f'{NOTES}/{ident}'
        try:
            with open(f'{base}/notes.json') as f:
                m = json.load(f)
            if m.get('format') == concepts.FORMAT or not os.path.exists(f'{base}/source.concepts'):
                continue
            work = tempfile.mkdtemp(dir=TMP)
            concepts.export(f'{base}/source.concepts', m['title'], f'{work}/note')
            stamp(f'{work}/note', ident, m.get('source'))
            shutil.copy2(f'{base}/source.concepts', f'{work}/note/source.concepts')
            install(ident, f'{work}/note', f'{work}/old')
            shutil.rmtree(work, ignore_errors=True)
            print(f'upgraded {ident}', flush=True)
        except Exception:
            traceback.print_exc()


def clean_library(lib):
    """Folders hold notes, one level deep; order lists note ids and 'f:<folder id>' at the top level."""
    folders = {}
    for fid, f in list(lib.get('folders', {}).items())[:500]:
        if not re.fullmatch(r'[0-9a-z]{1,24}', str(fid)):
            raise ValueError
        notes = [str(n) for n in f.get('notes', [])[:5000] if re.fullmatch(ID, str(n))]
        folders[str(fid)] = dict(name=' '.join(str(f.get('name', '')).split())[:80] or 'Folder', open=bool(f.get('open', True)), notes=notes)
    order = []
    for e in lib.get('order', [])[:5000]:
        e = str(e)
        if re.fullmatch(ID, e) or (e.startswith('f:') and e[2:] in folders):
            order.append(e)
    return dict(order=order, folders=folders)


def clean_edits(edits):
    """Keep only the shapes the viewer writes, as plain numbers."""
    def matrix(v):
        if len(v) not in (2, 6):
            raise ValueError
        return [float(x) for x in v]
    clean = {kind: {str(int(k)): matrix(v) for k, v in edits.get(kind, {}).items()} for kind in ('strokes', 'images')}
    clean['hidden'] = sorted({int(x) for x in edits.get('hidden', [])})
    clean['hiddenImages'] = sorted({int(x) for x in edits.get('hiddenImages', [])})
    clean['colors'] = {str(int(k)): int(v) & 0xFFFFFFFF for k, v in edits.get('colors', {}).items()}
    clean['ink'] = [dict(p=[float(x) for x in i['p']], w=float(i['w']), c=int(i['c']) & 0xFFFFFFFF, s=bool(i.get('s')), h=bool(i.get('h')), t=float(i.get('t', 0)))
                    for i in edits.get('ink', [])]
    return clean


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
            self.reply(200, f.read(), 'text/html; charset=utf-8', [('Cache-Control', 'no-cache')])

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
        if path in ('/favicon.svg', '/apple-touch-icon.png'):
            return self.file(f'{STATIC}{path}')
        if path == '/healthz':
            return self.json(200, dict(ok=True))
        if path == '/api/notes':
            return self.json(200, library())
        if path == '/api/library':
            if not os.path.exists(LIBRARY):
                return self.json(200, dict(order=[], folders={}))
            return self.file(LIBRARY, 'application/json')
        m = re.fullmatch(rf'/n/({ID})(/.*)?', path)
        if not m:
            return self.json(404, dict(error='Not found.'))
        ident, rest = m.group(1), m.group(2)
        base = f'{NOTES}/{ident}'
        if not os.path.isdir(base):
            return self.json(404, dict(error='This note doesn’t exist.'))
        if rest is None:
            return self.reply(308, extra=[('Location', f'/n/{ident}/')])
        if rest == '/':
            return self.page('viewer.html')
        if rest == '/notes.json':
            return self.file(f'{base}/notes.json', 'application/json')
        if rest == '/profile.json':
            if not os.path.exists(f'{base}/profile.json'):
                return self.json(200, {})
            return self.file(f'{base}/profile.json', 'application/json')
        if rest == '/edits.json':
            if not os.path.exists(f'{base}/edits.json'):
                return self.json(200, {})
            return self.file(f'{base}/edits.json', 'application/json')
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

    def do_POST(self):
        self.unread_body = True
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
        title = re.sub(r'\.concepts?$', '', os.path.basename(unquote(self.headers.get('X-Filename', 'Notes'))), flags=re.I).strip()[:120] or 'Notes'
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
                ident = pick_id(concepts.export(f'{work}/upload', title, f'{work}/note'), title)
                stamp(f'{work}/note', ident, title)
                target = f'{NOTES}/{ident}'
                old = f'{work}/old'
                os.rename(f'{work}/upload', f'{work}/note/source.concepts')
                install(ident, f'{work}/note', old)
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
        except (ValueError, TypeError, AttributeError, KeyError, IndexError):
            return self.json(400, dict(error='Those moves couldn’t be read.'))
        tmp = f'{target}/edits.json.tmp'
        with open(tmp, 'w') as f:
            json.dump(clean, f, separators=(',', ':'))
        os.replace(tmp, f'{target}/edits.json')
        self.json(200, dict(ok=True))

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
        with build_lock:
            shutil.rmtree(target)
        self.json(200, dict(ok=True))


if __name__ == '__main__':
    os.makedirs(NOTES, exist_ok=True)
    os.makedirs(TMP, exist_ok=True)
    upgrade_notes()
    ThreadingHTTPServer(('0.0.0.0', int(os.environ.get('PORT', 8000))), Handler).serve_forever()
