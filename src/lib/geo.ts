import { useCallback, useEffect, useRef, useState } from "react";

// DEV ONLY: `?fakegps=lat,lng` (remembered for the tab) replaces the GPS with a fixed point, for testing on a
// laptop. `import.meta.env.DEV` is false in production builds, so this code is removed from the live site.
if (import.meta.env.DEV) {
  const fromUrl = new URLSearchParams(location.search).get("fakegps");
  if (fromUrl) sessionStorage.setItem("hs:fakegps", fromUrl);
  const fake = sessionStorage.getItem("hs:fakegps");
  if (fake) {
    const [lat, lng] = fake.split(",").map(Number);
    const pos = () => ({ coords: { latitude: lat, longitude: lng, accuracy: 6, heading: null, speed: null }, timestamp: Date.now() }) as unknown as GeolocationPosition;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback) => setTimeout(() => ok(pos()), 100),
        watchPosition: (ok: PositionCallback) => {
          ok(pos());
          return window.setInterval(() => ok(pos()), 1000);
        },
        clearWatch: (id: number) => window.clearInterval(id),
      },
    });
  }
}

export interface GeoFix {
  lat: number;
  lng: number;
  acc: number;
  /** device-clock ms when the fix was taken */
  at: number;
  heading: number | null;
  speed: number | null;
}

export type GeoState = "idle" | "prompt" | "watching" | "denied" | "unavailable" | "unsupported";

/** Continuous high-accuracy GPS via watchPosition. */
export function useGeolocation(enabled: boolean) {
  const [state, setState] = useState<GeoState>("idle");
  const [fix, setFix] = useState<GeoFix | null>(null);
  const fixRef = useRef<GeoFix | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (!("geolocation" in navigator)) {
      setState("unsupported");
      return;
    }
    setState("prompt");
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const f: GeoFix = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          acc: p.coords.accuracy,
          at: p.timestamp || Date.now(),
          heading: p.coords.heading,
          speed: p.coords.speed,
        };
        fixRef.current = f;
        setFix(f);
        setState("watching");
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) setState("denied");
        else setState((s) => (s === "watching" ? s : "unavailable"));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled]);

  /** watchPosition goes quiet when the phone is still; poke it for a fresh reading. */
  const refresh = useCallback(() => {
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const f: GeoFix = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          acc: p.coords.accuracy,
          at: p.timestamp || Date.now(),
          heading: p.coords.heading,
          speed: p.coords.speed,
        };
        if (!fixRef.current || f.at >= fixRef.current.at) {
          fixRef.current = f;
          setFix(f);
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
    );
  }, []);

  /** A brand-new reading (never cached). Falls back to null after `timeoutMs`. */
  const freshFix = useCallback(
    (timeoutMs = 2500) =>
      new Promise<GeoFix | null>((resolve) => {
        if (!("geolocation" in navigator)) return resolve(null);
        const t0 = Date.now();
        let done = false;
        const finish = (f: GeoFix | null) => {
          if (done) return;
          done = true;
          resolve(f);
        };
        window.setTimeout(() => finish(null), timeoutMs + 200);
        navigator.geolocation.getCurrentPosition(
          (p) => {
            const f: GeoFix = {
              lat: p.coords.latitude,
              lng: p.coords.longitude,
              acc: p.coords.accuracy,
              // Some browsers stamp a re-used reading with an old timestamp; never claim it's newer than reality.
              at: Math.min(Date.now(), Math.max(p.timestamp || 0, t0 - 1)),
              heading: p.coords.heading,
              speed: p.coords.speed,
            };
            fixRef.current = f;
            setFix(f);
            finish(f);
          },
          () => finish(null),
          { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
        );
      }),
    [],
  );

  return { state, fix, fixRef, refresh, freshFix };
}

/** Ask for location once (used on the permission screen). */
export function requestLocationOnce(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("unsupported"));
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 20_000,
      maximumAge: 0,
    });
  });
}

/** Keep the screen on while the game runs, where the browser supports it. */
export function useWakeLock(active: boolean) {
  const [supported] = useState(() => typeof navigator !== "undefined" && "wakeLock" in navigator);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active || !supported) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        lock = await navigator.wakeLock.request("screen");
        if (cancelled) {
          lock.release();
          return;
        }
        setHeld(true);
        lock.addEventListener("release", () => setHeld(false));
      } catch {
        setHeld(false);
      }
    };
    const onVis = () => document.visibilityState === "visible" && acquire();
    acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      lock?.release().catch(() => {});
    };
  }, [active, supported]);
  return { supported, held };
}
