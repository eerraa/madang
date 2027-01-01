import WebSocket from 'ws';

// How long the Host waits before it syncs again. While the server can tell it that there is something to do, a sync in between
// only shows that this PC is on, and the server counts a PC as away after 100 s. Every sync costs the server a start and about
// 60 rows of its daily allowance, all day long.
export const nextSync = ({local, online, active, hints}) =>
  local && online ? 1500 : active ? 2500 : online && hints ? 40_000 : 15_000;

// Durable Object notifications are hints. The regular sync also runs while disconnected. activity gets the marks of the workers that
// their owner is looking at in the Console (host/ilson-activity.mjs).
export function watchWake(config, wake, activity, open = (url, options) => new WebSocket(url, options)) {
  let stopped = false, socket, timer, backoff = 1000, live = false;
  const sync = () => Promise.resolve().then(wake).catch(() => {});
  function connect() {
    if (stopped) return;
    const url = new URL('/device/v1/wake', config.origin);
    if (url.protocol !== 'https:') return;
    url.protocol = 'wss:';
    url.searchParams.set('hostId', config.hostId);
    socket = open(url, {
      headers: {Authorization: 'Bearer ' + config.token}, followRedirects: false,
      perMessageDeflate: false, handshakeTimeout: 12000, maxPayload: 256,
    });
    let answered = true;
    const ping = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      // After sleep or a change of network a connection can be dead without a close. Its hints would be lost.
      if (!answered) return socket.terminate();
      answered = false;
      socket.ping();
    }, 15000);
    // What the server had to say while there was no connection went to nobody, so ask once.
    socket.on('open', () => { live = true; if (!stopped) sync(); });
    // Only a connection that has lasted is tried again at once, or one that is always cut off would ask all the time.
    socket.on('pong', () => { answered = true; backoff = 1000; });
    socket.on('message', data => {
      if (stopped) return;
      const hint = data.toString(), marks = /^activity:([0-9a-f]{12}(?:,[0-9a-f]{12})*)$/.exec(hint)?.[1];
      if (hint === 'sync') sync();
      else if (marks) Promise.resolve(marks.split(',')).then(activity).catch(() => {});
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      live = false;
      clearInterval(ping);
      if (stopped) return;
      timer = setTimeout(connect, backoff + Math.random() * 500);
      backoff = Math.min(60000, backoff * 2);
    });
  }
  connect();
  return {live: () => live, stop() { stopped = true; clearTimeout(timer); socket?.terminate(); }};
}
