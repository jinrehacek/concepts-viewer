# Contributing to Concepts Viewer

## Reporting a bug

Tell us what you did, what you expected and what happened. Include the browser, operating system
and version of the viewer. For pen problems, include the tablet and stylus model and say whether
the problem appears while you write, after you lift the pen or after you reopen the drawing.

For import bugs, try to reproduce the problem in a new drawing with just the affected brush,
image or PDF page. Share it only if you have permission to publish everything in the file.
For security issues, follow [SECURITY.md](SECURITY.md).

## Working on a change

Follow [the development setup](README.md#develop) with Python 3.13, uv and Node.js 24.
Run the frontend watcher and the Python server in separate terminals. Use a disposable data folder.
You can start with a blank drawing in the library. For parser tests, the
[drawing fixture](tests/test_viewer.py) builds a small Concepts archive in memory.

- [Frontend](docs/frontend.md) explains how React dialogs communicate with the canvas.
- [Backend](docs/backend.md) covers HTTP requests, WebSockets and storage locks.
- [Offline saves](docs/offline.md) explains how edits survive a restart and reconnect.

Open a pull request against `main`. Describe the change and how you checked it. Include a screenshot
for layout changes or a short recording for pen and camera behavior when useful.

Run the [checks](README.md#develop) relevant to your change. Before the first browser run, install
Chromium with `uv run playwright install chromium`. For a bug fix, extend an existing test when it
can reproduce the failure. For example, to check that two editors keep their changes after a disconnect,
build the frontend and run `PYTHONPATH=app uv run python tests/offline.py remote_while_offline`.

Contributions use the project's [GPL-3.0-only license](LICENSE). Identify third-party code and assets
in the pull request and keep their original license notices.
