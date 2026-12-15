"""Run the viewer: python server.py. It listens on PORT (default 8000) and keeps notes in DATA_DIR (default /data).

Live rooms, presence and the save and upload locks are kept in this process's memory, so exactly one process
serves a data folder. This script runs uvicorn as one process with one event loop; HTTP views run in threads.
Don't start the ASGI app under several workers or a second server on the same folder."""

import contextlib
import fcntl
import os
import socket
import sys
import tempfile
import threading
import time

import uvicorn

import storage
from storage import initialize


def config(**options):
    import asgi

    return uvicorn.Config(
        asgi.application,
        lifespan='off',
        ws='websockets-sansio',
        ws_max_size=16384,
        ws_ping_interval=20,
        ws_ping_timeout=20,
        server_header=False,
        **options,
    )


def claim(folder):
    """Hold a lock on the data folder for the life of the process, so a second server can't share it."""
    try:
        lock = open(f'{folder}/.server.lock', 'a')  # held open until the process exits
    except PermissionError:
        sys.exit(f'Can’t write to {folder}. Make it writable by uid {os.getuid()}.')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(f'Another server is using {folder}. Only one may run per data folder.')
    return lock


@contextlib.contextmanager
def running(host='127.0.0.1', port=0):
    """Serve in a background thread, for tests. Yields the base URL. Call initialize() first."""
    sock = socket.create_server((host, port))
    server = uvicorn.Server(config(access_log=False, log_level='warning', timeout_graceful_shutdown=1))
    thread = threading.Thread(target=server.run, kwargs=dict(sockets=[sock]), daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive() or time.monotonic() > deadline:
            raise RuntimeError('The test server did not start.')
        time.sleep(0.01)
    try:
        yield f'http://{host}:{sock.getsockname()[1]}'
    finally:
        server.should_exit = True
        thread.join(10)
        sock.close()


def main():
    os.makedirs(storage.DATA, exist_ok=True)
    lock = claim(storage.DATA)
    # Rebuilds and crash recovery finish before the port opens. The healthcheck allows four minutes for it.
    initialize()
    # Django spools request bodies to temporary files. Keep them on the data disk: /tmp is memory in the container.
    tempfile.tempdir = storage.TMP
    uvicorn.Server(config(host='0.0.0.0', port=int(os.environ.get('PORT', 8000)), timeout_graceful_shutdown=5)).run()
    lock.close()


if __name__ == '__main__':
    main()
