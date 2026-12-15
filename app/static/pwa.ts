// Loaded by the notes list and the viewer: offline use, and on the notes list, sending edits that tabs closed
// offline left behind. The viewer sends its own note's edits as it loads, so it leaves them alone here.
import { startOffline } from './offline.js';
import { drainOrphans } from './viewer/drain.js';

startOffline();
if (location.pathname === '/') {
  const send = () => drainOrphans().catch(() => 0);
  send();
  addEventListener('online', send);
}
