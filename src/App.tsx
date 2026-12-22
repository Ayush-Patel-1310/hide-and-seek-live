import { lazy, Suspense, useEffect, useState } from "react";
import Home from "./screens/Home";
import Join from "./screens/Join";
const AdminApp = lazy(() => import("./screens/admin/AdminApp"));

/** Tiny path router: no extra dependency needed for four routes. */
export function navigate(to: string, replace = false) {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function usePath() {
  const [path, setPath] = useState(() => location.pathname + location.search);
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

export default function App() {
  const path = usePath();
  const url = new URL(path, location.origin);
  const join = url.pathname.match(/^\/join\/([A-Za-z0-9_-]{8,64})\/?$/);
  if (join) {
    const r = url.searchParams.get("role");
    return <Join key={join[1]} token={join[1]} roleHint={r === "seeker" ? "SEEKER" : r === "hider" ? "HIDER" : null} />;
  }
  if (url.pathname.startsWith("/admin"))
    return (
      <Suspense fallback={null}>
        <AdminApp path={url.pathname} />
      </Suspense>
    );
  return <Home />;
}
