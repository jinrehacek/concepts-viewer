"""Offline use in a real browser: the service worker, the outbox of unsaved edits and reconnecting.

Starts the server as a subprocess (`python app/server.py`), so it runs against either server implementation, and
can stop and restart it on the same port. Each scenario gets its own browser profile, which is kept across
"closing the browser" by reopening a persistent context on the same folder. Run after `npm run build`:

    PYTHONPATH=app uv run python tests/offline.py
"""

import argparse
import sys
import traceback
import urllib.error

from playwright.sync_api import sync_playwright

from offline_harness import CACHED, Device, Server
from offline_limits import (
    copy_full,
    copy_full_drain,
    copy_full_offline,
    expired_reset,
    offline_reset,
    storage_full,
    unkept_expired_reset,
)
from offline_saves import (
    ack_after_replace,
    crash_mid_save,
    drained_from_list,
    hanging_recovery,
    history_expired,
    list_read_hangs,
    list_retries,
    lost_answer,
    merged_copy,
    merged_orphan,
    merged_then_moved_on,
    recovery_read_hangs,
    recovery_refetch_hangs,
    refetch_other_drawing,
    remote_while_offline,
    replaced_while_offline,
    server_restart,
    two_tabs,
)
from offline_worker import (
    deleted_note,
    fresh_after_idle,
    hanging_network,
    installable,
    late_edits_reply,
    late_old_binary,
    launch_offline,
    reopen_offline,
    replaced_then_offline,
    server_errors,
    slow_first_visit,
    stale_copy,
)


def main():
    scenarios = [
        installable,
        reopen_offline,
        stale_copy,
        remote_while_offline,
        history_expired,
        lost_answer,
        crash_mid_save,
        two_tabs,
        server_restart,
        replaced_while_offline,
        storage_full,
        drained_from_list,
        list_read_hangs,
        replaced_then_offline,
        hanging_network,
        fresh_after_idle,
        slow_first_visit,
        list_retries,
        launch_offline,
        hanging_recovery,
        recovery_refetch_hangs,
        late_edits_reply,
        offline_reset,
        recovery_read_hangs,
        late_old_binary,
        server_errors,
        merged_copy,
        refetch_other_drawing,
        ack_after_replace,
        merged_orphan,
        copy_full,
        merged_then_moved_on,
        expired_reset,
        copy_full_drain,
        copy_full_offline,
        unkept_expired_reset,
        deleted_note,
    ]
    parser = argparse.ArgumentParser()
    parser.add_argument('--shard', type=int, choices=(1, 2), help='Run one half of the offline suite')
    parser.add_argument('names', nargs='*')
    args = parser.parse_args()
    unknown = set(args.names) - {scenario.__name__ for scenario in scenarios}
    if unknown:
        parser.error(f'Unknown scenarios: {sorted(unknown)}')
    if args.names:
        if args.shard:
            parser.error('Choose either a shard or named scenarios')
        scenarios = [scenario for scenario in scenarios if scenario.__name__ in args.names]
    elif args.shard:
        scenarios = scenarios[args.shard - 1 :: 2]

    server = Server()
    try:
        with sync_playwright() as pw:
            for scenario in scenarios:
                device = Device(pw, server)
                try:
                    scenario(device, server)
                except BaseException:
                    # What the pages said, and what they show, help more than the timeout.
                    traceback.print_exc()
                    for page in device.context.pages:
                        try:
                            print(page.url, page.evaluate("document.getElementById('status')?.textContent"))
                            print('cached:', page.evaluate(CACHED))
                        except Exception as error:
                            print(page.url, error)
                    print('\n'.join(line for line in device.log if 'GL Driver' not in line)[-4000:])
                    raise
                finally:
                    device.close()
                print('ok', scenario.__name__, flush=True)
    finally:
        server.stop()
    print('Offline passed: install, reopen offline, merges, lost answers, crashes, two tabs, restarts, replacement.')


if __name__ == '__main__':
    try:
        main()
    except urllib.error.HTTPError as error:
        print(error.read().decode(), file=sys.stderr)
        raise
