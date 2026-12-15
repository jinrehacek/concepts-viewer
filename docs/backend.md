# Server

The server is a Django project on ASGI, served by uvicorn. Django handles HTTP. A Channels consumer handles the
WebSocket at `/n/<id>/live`. There is no database. Notes are folders on disk.

## Files

| File | Role |
| --- | --- |
| `app/server.py` | Entry point: `python server.py`. Locks the data folder, recovers interrupted swaps, rebuilds outdated notes, then starts uvicorn. Also `running()`, which tests use to serve in a thread |
| `app/asgi.py` | The ASGI application: routes HTTP to Django and the WebSocket to `live.Live`, and limits request bodies per route |
| `app/settings.py` | Django settings from the environment |
| `app/urls.py`, `app/views.py` | Every HTTP address and its view |
| `app/live.py` | Live rooms: ink previews, shared views and saved revisions |
| `app/storage.py` | Notes on disk: install, replace, archive, recover, upgrade |
| `app/canvases.py` | Blank drawings, PDF previews and page placement |
| `app/edits.py` | Revision-aware saves and the three-way merge of crossing saves |
| `app/concepts.py`, `app/exporter.py` | The `.concepts` decoder and the converter to `notes.json` and `notes.bin` |

## One process

Live rooms, presence, `build_lock` and `edits_lock` are kept in the server's memory. Two processes on one data
folder would each have their own rooms, and their saves could interleave. `server.py` therefore runs uvicorn as a
single process with one event loop, and it holds an exclusive `flock` on `DATA_DIR/.server.lock` while it runs. A
second server on the same folder exits with an error. Don't run `asgi:application` under several workers.

Django runs each HTTP view in its own thread, so a long upload doesn't hold up other requests. WebSocket consumers
run on the event loop. Two rules keep them apart:

- Nothing on the event loop waits for `edits_lock` or `build_lock`. A socket joining a room takes `edits_lock` in a
  worker thread. It reads the current revision and joins the room under that lock, so a save that lands between
  page load and connection still reaches the page.
- A save publishes its revision from its request thread. Each socket's `Outbox` passes the message to the event
  loop with `call_soon_threadsafe`.

Each socket may have 64 messages waiting. Past 32, new views are dropped, because the next view replaces them
anyway. At 64 the socket is closed with code 1008, and the page reconnects and catches up. A slow reader never holds
up a save.

Scaling past one process would need the rooms in a channel layer such as Redis and the save lock in the filesystem
or a database. Nothing needs that yet.

## Request bodies

Django reads a whole request body before the view runs. `asgi.py` checks `Content-Length` against the route's limit
first. The defaults are 2 GiB for Concepts uploads, 256 MiB for PDFs, 64 MiB for edits, 4 MiB for the library
layout and 4 KiB for creating or renaming a drawing. If the body is too large or its length is missing, the server never reads it. The view answers 411 or 413 from the headers, and the
connection closes. `server.py` points Python's temporary folder at `DATA_DIR/tmp`, so Django spools large uploads
to disk instead of to the container's `/tmp`, which is memory.

## Security

- Every write needs the `X-Concepts-Action: 1` header. A cross-site page can't send it without a CORS preflight,
  and the server answers none. Django's CSRF middleware is off, because the browser code sends no token.
- The WebSocket accepts only an `Origin` that matches `Host`.
- Every response carries the same Content-Security-Policy as before, `X-Content-Type-Options: nosniff` and
  `X-Robots-Tag: noindex, nofollow`.

## Adding accounts later

Nothing here logs anyone in. If accounts come, Django's own pieces fit without changing the request flow:

1. Add a database to `DATABASES`, then `django.contrib.auth`, `django.contrib.contenttypes` and
   `django.contrib.sessions` to `INSTALLED_APPS`, and the session and authentication middleware to `MIDDLEWARE`.
2. Set a fixed `SECRET_KEY`. It's random per start today, because nothing signs anything yet.
3. Wrap the WebSocket router in `channels.auth.AuthMiddlewareStack`. The consumer then sees `scope['user']`.
4. Once session cookies exist, decide whether the `X-Concepts-Action` header is still enough, or turn on Django's
   CSRF protection and teach the browser code to send the token.
