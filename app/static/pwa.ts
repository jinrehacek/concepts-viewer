// Loaded by the notes list and the viewer: offline use, and on the notes list, sending edits that tabs closed
// offline left behind. The viewer sends its own note's edits as it loads, so it leaves them alone here.
import { startOffline } from './offline.js';
import { drainOrphans } from './viewer/drain.js';

startOffline();
if (location.pathname === '/') {
  // The server may be away while the device stays online, so no online event comes: try again, less often each time.
  let wait = 1000,
    timer = 0;
  const send = async () => {
    clearTimeout(timer);
    const { retry } = await drainOrphans().catch(() => ({ retry: true }));
    if (!retry) wait = 1000;
    else {
      timer = setTimeout(send, wait);
      wait = Math.min(wait * 2, 30000);
    }
  };
  send();
  addEventListener('online', send);
}
