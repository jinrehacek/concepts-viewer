# Self-hosting Concepts Viewer

Start with the [Docker Compose instructions](../README.md#run-locally). Compose binds the viewer
to loopback. Keep that binding if you put an authenticated reverse proxy on the same host.
Forward WebSocket connections as well as HTTP requests. Read [Security](../SECURITY.md) before sharing access.

Set `VIEWER_PORT` to change the host port and `VIEWER_DATA` to change the host data directory.
The container runs as UID 1000 with a read-only root filesystem. Create the data directory before
starting Compose and make sure UID 1000 can write to it.

## Configuration

The server reads these environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | `/data` | Folder for notes, the archive and the library layout |
| `PORT` | `8000` | Port the server listens on, on all interfaces |
| `HOME_LINK` | unset | URL for a footer link on the notes list. Unset, there is no footer |
| `SHOW_PALETTE` | unset | `1` shows a link to `palette.png` on the notes list |
| `MAX_UPLOAD_BYTES` | 2 GiB | Largest accepted upload |
| `ALLOWED_HOSTS` | `*` | Comma-separated host names the server answers to |
| `SECRET_KEY` | random per start | Unused today. Accounts or sessions would require a fixed key. |

`compose.yaml` defaults `HOME_LINK` and `SHOW_PALETTE` to the maintainer's instance. That gives a footer link to the
maintainer's server and a link to their colour legend. To turn both off, put this in a `.env` file next to
`compose.yaml`:

    HOME_LINK=
    SHOW_PALETTE=0

## Data folder

Each note is a folder in `notes/` holding `notes.json`, `notes.bin`, the uploaded `source.concepts`, extracted
images, `edits.json` and the last 50 edit states in `history/`. A replaced drawing moves to `archive/` with its edits.
`library.json` holds folders and the order of the notes list. Back the whole folder up while the server is stopped.
The server writes each JSON file to a temporary file, syncs it to disk and renames it over the old one, so a crash
leaves either the old file or the new one.

Only one server process may use a data folder. Live drawing rooms and the locks that order saves are kept in the
server's memory, and the server holds `.server.lock` in the data folder to refuse a second process.
