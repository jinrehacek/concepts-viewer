# Security

## Reporting a vulnerability

Use **Report a vulnerability** in the repository's [Security tab](https://github.com/jinrehacek/concepts-viewer/security)
when available. If the button is missing, open an issue asking @jinrehacek for a private reporting channel.
Leave the details out of the issue.

In the private report, include the affected version or commit, the impact and the shortest steps
that reproduce it. Use a disposable drawing. Remove credentials, private URLs and personal notes
from logs and screenshots.

## Running a shared instance

Everyone who can reach the viewer can read, edit and delete drawings across the library.
A link to a single drawing gives no isolation. Use separate instances and data folders for groups
that should not see each other's work.

Keep the viewer on a private network or require authentication at a reverse proxy. Cover the entire
site, including API requests and WebSockets. Keep the backend port private.

The browser keeps [offline copies](docs/offline.md) of opened drawings. Anyone using the same browser
profile may be able to read them after access to the server ends. On shared devices, use separate
profiles. Confirm that edits have synced before clearing site data, or you may lose unsent work.
