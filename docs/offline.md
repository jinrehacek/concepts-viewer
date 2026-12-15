# Offline use

The viewer works as an installable web app. A note opened once on a device can be read and edited there offline,
after the browser has been closed, and its edits are sent when the device reconnects.

## Pieces

| File | Role |
| --- | --- |
| `app/static/sw.ts` | The service worker, served as `/sw.js`. It keeps a copy of the pages, scripts and note files that load, and answers from that copy only when the network fails or takes longer than 5 seconds. After one such wait it answers from the copy at once, until the network answers again |
| `app/static/offline.ts`, `app/static/pwa.ts` | Registers the worker and gives it the files the page loaded before the worker took control. On the notes list, it also sends edits that closed tabs left behind |
| `app/static/manifest.webmanifest` | Name, icons and start page for installing the app |
| `viewer/queue.ts` | The save queue. An unanswered save is resent unchanged, with the same id, before any newer edits. Failed saves retry with backoff, from 1 to 30 seconds |
| `viewer/outbox.ts` | Unsaved edits in IndexedDB, one record per tab, each guarded by a Web Lock while its tab is open |
| `viewer/drain.ts` | Sends saves and the records of closed tabs |
| `viewer/recover.ts` | Runs as a note loads. It first sends what earlier visits left unsaved. Offline, it shows the newest of those edits instead |
| `viewer/merge.ts` | `merge_edits` from `app/edits.py`, ported to TypeScript, for edits whose base revision the server no longer has |
| `viewer/stuck.ts`, `ui/recovery.tsx` | The dialog for unsaved edits that the current drawing can't take |

## What happens to an edit

1. An edit is saved 350 ms after the last change, as today. Before the request goes out, the whole edit state is
   written to IndexedDB as an attempt with a fresh save id. Edits made while that request is pending are kept as a draft.
2. On success, the offline copy of `edits.json` is updated, and then the record is deleted, so the note reopens
   offline as it was. When the server merged the save with someone else's, the page reads the merged result first.
   If the copy can't be written, for example because Cache Storage is full, the record stays, with nothing left to
   send. The tab's next save tries the copy again. Once the tab is closed, the next page that loads does, and the
   notes list keeps trying with backoff.
3. On a network error or a 5xx answer, the record stays, and a toast says the changes are kept on the device. The
   queue retries with backoff. It also retries when the browser reports `online` and when the live connection reopens.
4. When the tab closes, its lock is released. The next page that opens the note sends the record first. If that
   page is offline, it shows the record's edits and takes the record over. If the server hasn't answered after
   4 seconds, the page stops waiting and shows the record's edits too. The notes list sends records for every note.

A save that gets no answer within 60 seconds is cancelled and retried later with the same id.

The save id travels in the request body as `save`. The server remembers the last 200 ids per note in
`history/saves.json`. A save that arrives twice, because its answer was lost, is applied once. The server answers
the repeat with the first result. Servers without this change ignore the field.

## Other editors and replaced drawings

- **Someone else saved meanwhile.** The server merges three ways against its saved history, as it always has for
  saves that crossed. This tab then updates in place.
- **Offline for more than 50 revisions.** The server no longer has the base, and it answers 409 `expired`. The tab
  stores its work and reloads. The load fetches the current edits, merges on the device with `merge.ts`, and sends
  the result as a new save. Where both sides changed the same item, this device's change wins, as in the server merge.
  *Put everything back* goes the same way. If the device couldn't store the reset, a reload would lose it, so the
  page stays, drops the reset and says so.
- **The drawing was uploaded again with changes.** Edits refer to stroke numbers, so they can't be applied to a new
  version. The record stays, and the viewer asks what to do with it:
  - *Add my strokes here* copies only new handwriting into the new version. Moves, deletions and colour changes
    to the old version's strokes can't be carried over.
  - *Download* saves the kept edits as JSON.
  - *Discard* deletes them.
  - *Decide later* asks again on the next visit.
- **The note was deleted.** The device drops the record and its offline copy, and a toast says the changes can't be saved.

## What stays on the device

- **Cache Storage**, under `concepts-offline-v1`:
  - the notes list
  - `/api/notes` and `/api/library`
  - the static files
  - for each note opened: its page, `notes.json`, `notes.bin`, `edits.json`, `profile.json` and images

  Archived notes and anything outside this server aren't kept.
- **IndexedDB**, in the `concepts-offline` database: the outbox. A record exists only while a tab has edits the
  server doesn't have yet.

A copy is removed when:

- the notes list loads and no longer lists the note
- the note's page or `notes.json` answers 404
- `notes.json` shows a new drawing generation. The old `notes.bin` and edits are then never paired with the new manifest.

Presence data, such as the viewer id, its secret and the display name, is never written to these stores.

There are no accounts, so the copy belongs to the browser profile. Anyone using that profile can read the notes it
has opened. To remove everything, clear the site's data in the browser. If accounts come, the server should send
`Clear-Site-Data: "storage"` on sign-out.

The browser may evict this data when it runs low on space. The viewer asks for persistent storage the first time
it keeps unsaved edits. If IndexedDB refuses a write, for example because storage is full, a toast says so. The
page then won't go back to the list while edits are unsaved, and saving continues once the connection returns.

## Limitations

- Only notes opened online on this device are available offline. Opening another note offline shows a message.
- Uploading, renaming, deleting, folders and reordering need a connection. *Put everything back as uploaded* needs earlier
  edits to have reached the server. Once sent, the reset is kept and resent like any save. If it gets no answer and
  the device has no room to keep it, it is dropped with a message.
- Edits made in the last 350 ms before the browser process is killed can be lost. Closing a tab or hiding the page
  stores them first.
- When several tabs closed offline, reopening the note offline shows the newest tab's edits. The others are sent,
  and appear, once the device is back online.
- Edits are sent while a page of this site is open. There is no background sync.
- Without Web Locks, which need HTTPS or localhost, a record can't tell its own tab from a closed one. The save ids
  keep the resulting double sends harmless. Over plain HTTP there is no service worker, so nothing works offline,
  but edits are still kept on the device and resent.
- A note page that was never opened online falls back to another note's cached page. That page then says the note
  isn't on this device.

## Reproduce by hand

1. Run the server and open a note over `http://localhost:8000` or HTTPS. Wait a moment for the worker to install.
2. In DevTools, open *Application → Service workers* and tick *Offline*, or stop the server.
3. Reload the note. A toast says it shows the copy on this device. Draw a stroke, then close the browser.
4. Start the browser again while still offline, and open the note. The stroke is there. *Application → IndexedDB →
   concepts-offline → outbox* shows the record.
5. Go back online. Within a few seconds the stroke is on the server (`/n/<id>/edits.json`), and the record is gone.

`tests/offline.py` automates this and the cases above, with Chromium through Playwright. The scenarios are in
`tests/offline_worker.py`, `tests/offline_saves.py` and `tests/offline_limits.py`. Name scenarios to run only those:

    npm run build && PYTHONPATH=app uv run python tests/offline.py [scenario ...]
