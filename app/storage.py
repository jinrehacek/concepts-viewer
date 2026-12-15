"""On-disk notes, library layout, replacement and recovery."""

import contextlib
import json
import os
import re
import shutil
import tempfile
import threading
import traceback
import uuid
import zipfile

import exporter

DATA = os.environ.get('DATA_DIR', '/data')
NOTES = f'{DATA}/notes'
TMP = f'{DATA}/tmp'
LIBRARY = f'{DATA}/library.json'  # folders and the order of the notes list
ARCHIVE = f'{DATA}/archive'
PENDING = f'{DATA}/pending'
ID = r'[0-9a-fA-F-]{32,36}'
build_lock = threading.Lock()
edits_lock = threading.Lock()


def library(root=None):
    root = root or NOTES
    rows = []
    for ident in os.listdir(root):
        try:
            with open(f'{root}/{ident}/notes.json') as f:
                m = json.load(f)
            # The stored file keeps the upload time; notes.json changes on rename.
            src = f'{root}/{ident}/source.concepts'
            uploaded = os.path.getmtime(src if os.path.exists(src) else f'{root}/{ident}/notes.json')
            uploaded = m.get('created', uploaded)  # a drawing started in the viewer
            if root == ARCHIVE:
                uploaded = os.stat(f'{root}/{ident}').st_ctime
            rows.append(dict(id=ident, title=m['title'], stats=m['stats'], uploaded=uploaded))
        except (OSError, ValueError, KeyError):
            continue
    return sorted(rows, key=lambda r: -r['uploaded'])


def resources(folder):
    # Repacking a ZIP does not change a drawing. Replacing an embedded
    # image can leave tree.pack unchanged.
    with zipfile.ZipFile(f'{folder}/source.concepts') as archive:
        return {i.filename: (i.CRC, i.file_size) for i in archive.infolist() if i.filename.startswith('resources/')}


def sync_dir(path):
    """Make renames and new files in a folder survive a power cut."""
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def sync_file(path):
    with open(path, 'rb') as f:
        os.fsync(f.fileno())


def sync_tree(root):
    """Put every file and folder under root on disk, so a renamed folder never arrives with empty files."""
    for folder, _, files in os.walk(root):
        for name in files:
            sync_file(f'{folder}/{name}')
        sync_dir(folder)


def write_json(path, obj):
    # A temp file of its own, so two requests writing at once can't interleave into one file.
    folder = os.path.dirname(path) or '.'
    fd, tmp = tempfile.mkstemp(dir=folder, suffix='.tmp')
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(obj, f, separators=(',', ':'))
            f.flush()
            # On disk before the rename, so a crash leaves the old file or the new one, never an empty one.
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.remove(tmp)
        raise
    sync_dir(folder)


def install(ident, built):
    # The upload is still private. Flush its source and images before blocking other notes' saves.
    sync_tree(built)
    with edits_lock:
        target = f'{NOTES}/{ident}'
        if not os.path.isdir(target):
            os.rename(built, target)
            sync_dir(NOTES)
            return
        with open(f'{target}/notes.json') as f:
            old_meta = json.load(f)
        with open(f'{built}/notes.json') as f:
            meta = json.load(f)
        same = (
            old_meta.get('fingerprint') == meta['fingerprint']
            and os.path.isfile(f'{target}/source.concepts')
            and resources(target) == resources(built)
        )
        if same:
            for name in ('edits.json', 'history'):
                path = f'{target}/{name}'
                if os.path.isdir(path):
                    shutil.copytree(path, f'{built}/{name}')
                    sync_tree(f'{built}/{name}')
                elif os.path.isfile(path):
                    shutil.copy(path, f'{built}/{name}')
                    sync_file(f'{built}/{name}')
        # The note's profile (heading colours, hand-tuned sections) is kept across uploads.
        if os.path.exists(f'{target}/profile.json'):
            shutil.copy(f'{target}/profile.json', f'{built}/profile.json')
            sync_file(f'{built}/profile.json')
        # A name given in the viewer outlives re-uploads of the file.
        if old_meta.get('renamed'):
            meta.update(title=old_meta['title'], renamed=True)
        # A -> B -> A still starts a fresh edit history.
        meta['generation'] = old_meta.get('generation', old_meta.get('fingerprint')) if same else str(uuid.uuid4())
        write_json(f'{built}/notes.json', meta)

        # Keep the previous directory outside request cleanup until the swap commits.
        key = 'same' if same else str(uuid.uuid4())
        pending = f'{PENDING}/{ident}.{key}'
        os.rename(target, pending)
        sync_dir(PENDING)
        try:
            os.rename(built, target)
        except BaseException:
            os.rename(pending, target)
            raise
        sync_dir(NOTES)
        finish_swap(ident, key)


def finish_swap(ident, key):
    pending = f'{PENDING}/{ident}.{key}'
    target = f'{NOTES}/{ident}'
    if not os.path.exists(target):
        os.rename(pending, target)
        sync_dir(NOTES)
    elif key == 'same':
        shutil.rmtree(pending)
    else:
        os.rename(pending, f'{ARCHIVE}/{key}')
        sync_dir(ARCHIVE)
    sync_dir(PENDING)


def initialize():
    """Run once at startup, before serving: one server owns the data folder (server.py)."""
    for path in (NOTES, TMP, ARCHIVE, PENDING):
        os.makedirs(path, exist_ok=True)
    # Work folders and spooled bodies of uploads that died with the last process.
    for name in os.listdir(TMP):
        path = f'{TMP}/{name}'
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
        else:
            with contextlib.suppress(FileNotFoundError):
                os.remove(path)
    for name in os.listdir(PENDING):
        finish_swap(*name.split('.', 1))
    upgrade_notes()


def source_key(name):
    return ' '.join(str(name).split()).casefold()


def stored_source(ident):
    """The file name a note was uploaded from. Notes from before this was recorded fall back to an unrenamed title."""
    with open(f'{NOTES}/{ident}/notes.json') as f:
        m = json.load(f)
    if m.get('blank'):
        return None  # a drawing started in the viewer never matches an upload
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
            if m.get('format', 0) >= exporter.FORMAT or not os.path.exists(f'{base}/source.concepts'):
                continue
            work = tempfile.mkdtemp(dir=TMP)
            try:
                exporter.export(f'{base}/source.concepts', m['title'], f'{work}/note')
                stamp(f'{work}/note', ident, m.get('source'))
                shutil.copy2(f'{base}/source.concepts', f'{work}/note/source.concepts')
                install(ident, f'{work}/note')
            finally:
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
        folders[str(fid)] = dict(
            name=' '.join(str(f.get('name', '')).split())[:80] or 'Folder', open=bool(f.get('open', True)), notes=notes
        )
    order = []
    for e in lib.get('order', [])[:5000]:
        e = str(e)
        if re.fullmatch(ID, e) or (e.startswith('f:') and e[2:] in folders):
            order.append(e)
    return dict(order=order, folders=folders)
