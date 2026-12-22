import type { Role } from "../../shared/protocol";

export interface PlayerSession {
  session: string;
  playerId: string;
  alias: string;
  role: Role;
}

const key = (token: string) => `hs:session:${token}`;

export function loadSession(token: string): PlayerSession | null {
  try {
    const raw = localStorage.getItem(key(token));
    return raw ? (JSON.parse(raw) as PlayerSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(token: string, s: PlayerSession) {
  try {
    localStorage.setItem(key(token), JSON.stringify(s));
  } catch {
    /* private mode: session lasts only while the tab stays open */
  }
}

export function clearSession(token: string) {
  try {
    localStorage.removeItem(key(token));
  } catch {
    /* ignore */
  }
}
