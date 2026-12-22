import { useEffect, useRef, useState, useCallback } from "react";
import type { ClientMsg, ServerMsg } from "../../shared/protocol";
import { wsUrl } from "./api";

export type ConnState = "connecting" | "connected" | "reconnecting" | "disconnected";

/**
 * Reconnecting WebSocket. `onOpen` runs on every (re)connect, so auth + resync happen automatically.
 * Stops for good when the server closes with a 4xxx code (removed / bad session).
 */
export function useSocket(
  path: string | null,
  handlers: { onOpen?: (send: (m: ClientMsg) => void) => void; onMessage: (m: ServerMsg) => void },
) {
  const [state, setState] = useState<ConnState>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const h = useRef(handlers);
  h.current = handlers;

  const send = useCallback((m: ClientMsg) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(m));
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let attempt = 0;
    let timer: number | undefined;
    let heartbeat: number | undefined;

    const connect = () => {
      if (stopped) return;
      const ws = new WebSocket(wsUrl(path));
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setState("connected");
        h.current.onOpen?.((m) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)));
        window.clearInterval(heartbeat);
        heartbeat = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "PLAYER_HEARTBEAT" }));
        }, 20_000);
      };
      ws.onmessage = (e) => {
        try {
          h.current.onMessage(JSON.parse(e.data));
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = (e) => {
        window.clearInterval(heartbeat);
        if (wsRef.current === ws) wsRef.current = null;
        if (stopped) return;
        if (e.code >= 4000 && e.code < 5000) {
          setState("disconnected");
          return;
        }
        setState(attempt > 4 ? "disconnected" : "reconnecting");
        const delay = Math.min(8000, 600 * 2 ** attempt) + Math.random() * 400;
        attempt++;
        timer = window.setTimeout(connect, delay);
      };
    };

    // Reconnect immediately when the phone comes back to the foreground.
    const onVisible = () => {
      if (document.visibilityState === "visible" && !wsRef.current) {
        window.clearTimeout(timer);
        attempt = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      wsRef.current?.close(1000, "unmount");
    };
  }, [path]);

  return { state, send };
}
