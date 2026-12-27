import express from 'express';

// Server-Sent Events hub. Each signed-in user can have several open tabs; events
// are tiny JSON payloads telling the client to refresh a view or show a toast.

const subscribers = new Map();

export function addSubscriber(userId, res) {
  if (!subscribers.has(userId)) subscribers.set(userId, new Set());
  subscribers.get(userId).add(res);
  return () => {
    const set = subscribers.get(userId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) subscribers.delete(userId);
  };
}

export function emitUser(userId, event, data = {}) {
  const set = subscribers.get(userId);
  if (!set || set.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      /* the connection cleanup will remove it */
    }
  }
}

export function emitAll(event, data = {}, filter = null) {
  for (const userId of [...subscribers.keys()]) {
    if (filter && !filter(userId)) continue;
    emitUser(userId, event, data);
  }
}

export const sseRouter = express.Router();

sseRouter.get('/', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ userId: req.user.id })}\n\n`);
  const remove = addSubscriber(req.user.id, res);
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 20000);
  req.on('close', () => {
    clearInterval(heartbeat);
    remove();
  });
});
