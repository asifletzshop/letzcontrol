import { useEffect, useRef } from 'react';

// One shared Server-Sent Events connection per tab. Components subscribe to
// named events ("mail:new", "mail:changed", "drive:changed", "workspace:changed",
// "mail:send-error") and refresh whatever they are showing.

type RealtimeHandler = (data: Record<string, unknown>) => void;

const EVENTS = [
  'connected',
  'mail:new',
  'mail:changed',
  'drive:changed',
  'workspace:changed',
  'mail:send-error',
] as const;

const listeners = new Map<string, Set<RealtimeHandler>>();
let source: EventSource | null = null;
let openCount = 0;

function dispatch(event: string, payload: Record<string, unknown>) {
  const set = listeners.get(event);
  if (!set || set.size === 0) return;
  for (const handler of [...set]) {
    try {
      handler(payload);
    } catch {
      /* a broken listener must not stop the others */
    }
  }
}

function ensureSource() {
  if (source || typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events', { withCredentials: true });
  for (const event of EVENTS) {
    es.addEventListener(event, (message) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse((message as MessageEvent).data || '{}') as Record<string, unknown>;
      } catch {
        /* keep an empty payload */
      }
      dispatch(event, payload);
    });
  }
  source = es;
}

function subscribe(event: string, handler: RealtimeHandler): () => void {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(handler);
  openCount += 1;
  ensureSource();
  return () => {
    const set = listeners.get(event);
    set?.delete(handler);
    if (set && set.size === 0) listeners.delete(event);
    openCount = Math.max(0, openCount - 1);
    if (openCount === 0 && source) {
      // Defer closing briefly so remounts in the same tick reuse the stream.
      window.setTimeout(() => {
        if (openCount === 0 && source) {
          source.close();
          source = null;
        }
      }, 1500);
    }
  };
}

export function useRealtime(event: string, handler: RealtimeHandler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe(event, (data) => ref.current(data)), [event]);
}
