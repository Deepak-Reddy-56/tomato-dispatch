import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useLocation,
  Link,
  useNavigationType,
} from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "./auth";
import { Brand, ErrorText } from "./components";
import { Login } from "./login";
import { Admin } from "./admin";
import { Restaurant } from "./restaurant";
import { Customer } from "./customer";
import { Rider } from "./rider";
import type { Account, Role } from "./api";
import "./style.css";
import { destinations, NavIcon } from "./navigation";

const views = { admin: Admin, restaurant: Restaurant, customer: Customer, rider: Rider };

function AccountMenu({ account }: { account: Account }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const menu = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    // Native details stays open on outside clicks; behave like a menu.
    function onPointer(event: PointerEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || !menu.current?.open || !menu.current.contains(document.activeElement)) return;
      event.preventDefault();
      menu.current.open = false;
      menu.current.querySelector("summary")?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  async function signOut(all = false) {
    setBusy(true);
    setError(null);
    try {
      await logout(all);
      navigate("/login", { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return <details className="account-menu" ref={menu}>
    <summary aria-label="Account and session">
      <span className="account-name">{account.display_name}</span>
      <span className="avatar">{account.display_name.slice(0,1).toUpperCase()}</span>
    </summary>
    <div className="account-menu-body">
      <div><strong>{account.display_name}</strong><small>{account.role}</small></div>
      <button className="secondary" onClick={() => void signOut()} disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button>
      <button className="link" onClick={() => void signOut(true)} disabled={busy}>Sign out all devices</button>
      <ErrorText error={error}/>
    </div>
  </details>;
}

function Dashboard({ role }: { role: Role }) {
  const { account, checking } = useAuth();
  const location = useLocation();
  const navigationType = useNavigationType();
  const sections = destinations[role];
  const [, , pathSection] = location.pathname.split("/");
  const section = pathSection || sections[0][1];
  const selectedSection = section === "menu" && role === "customer" ? "explore" : section === "receipt" ? "orders" : section;
  useEffect(() => {
    if (navigationType !== "POP") window.scrollTo({ top: 0, behavior: "instant" });
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [location.pathname, navigationType]);
  // Counts come from queries the active workspace already runs.
  const [badges, setBadges] = useState<Record<string, number>>({});
  const onBadge = useCallback((id: string, count: number) =>
    setBadges(current => (current[id] ?? 0) === count ? current : { ...current, [id]: count }), []);
  if (checking)
    return (
      <div className="center-screen">
        <Brand />
        <p role="status">Checking your session…</p>
      </div>
    );
  if (!account) return <Navigate to="/login" replace />;
  if (account.role !== role)
    return <Navigate to={"/" + account.role} replace />;
  const View = views[role];
  return (
    <div className={"workspace workspace-" + role}>
      <a href="#main" className="skip">
        Skip to content
      </a>
      <nav className="dock" aria-label="Workspace">
        {sections.map(([label, id, shortLabel], index) => <Link key={id}
          to={"/" + role + (index === 0 ? "" : "/" + id)}
          aria-label={label} aria-current={selectedSection === id ? "page" : undefined}
          className="dock-link">
          <span className="dock-icon"><NavIcon name={id}/>
            {!!badges[id] && <span className="dock-badge" key={badges[id]}>{badges[id] > 99 ? "99+" : badges[id]}</span>}</span>
          <span className="dock-label">{label}</span><span className="dock-short">{shortLabel}</span>
        </Link>)}
      </nav>
      <header className="topbar">
        <Brand />
        <AccountMenu account={account} />
      </header>
      <main id="main" tabIndex={-1} className="main">
        <View section={section} onBadge={onBadge} />
      </main>
    </div>
  );
}
const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 5000, refetchOnWindowFocus: true },
  },
});
function App() {
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter basename="/app">
        <AuthProvider>
          <Routes>
            <Route path="/" element={<Login />} />
            <Route path="/login" element={<Login />} />
            {(["customer", "restaurant", "rider", "admin"] as Role[]).map(
              (role) => (
                <Route
                  path={"/" + role + "/*"}
                  key={role}
                  element={<Dashboard role={role} />}
                />
              ),
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
