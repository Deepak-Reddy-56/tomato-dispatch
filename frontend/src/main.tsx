import { useEffect, useState } from "react";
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
import type { Role } from "./api";
import "./style.css";
import { destinations, NavIcon } from "./navigation";

const configs = {
  admin: {
    title: "Operations centre",
    subtitle: "Manage accounts and monitor the delivery lifecycle.",
    component: Admin,
  },
  restaurant: {
    title: "Kitchen console",
    subtitle: "Prepare orders, update your menu and coordinate pickups.",
    component: Restaurant,
  },
  customer: {
    title: "Your delivery workspace",
    subtitle: "Discover local kitchens and follow your orders.",
    component: Customer,
  },
  rider: {
    title: "Rider workspace",
    subtitle: "Manage offers, GPS and assigned deliveries.",
    component: Rider,
  },
};
function Dashboard({ role }: { role: Role }) {
  const { account, checking, logout } = useAuth();
  const navigate = useNavigate();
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
  const [error, setError] = useState<unknown>(null),
    [busy, setBusy] = useState(false);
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
  const config = configs[role],
    View = config.component;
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
  return (
    <div className={"workspace workspace-" + role}>
      <a href="#main" className="skip">
        Skip to content
      </a>
      <nav className="dock" aria-label="Workspace">
        {sections.map(([label, id], index) => <Link key={id}
          to={"/" + role + (index === 0 ? "" : "/" + id)}
          aria-label={label} aria-current={selectedSection === id ? "page" : undefined}
          className="dock-link">
          <NavIcon name={id}/><span>{label}</span>
        </Link>)}
      </nav>
      <main id="main" tabIndex={-1} className="main">
        <header className="topbar portal-topbar">
          <Brand />
          <div className="account-toolbar">
            <span className="workspace-pill">{account.display_name}</span>
            <details className="account-menu">
              <summary aria-label="Account and session"><span className="avatar">{account.display_name.slice(0,1).toUpperCase()}</span></summary>
              <div className="account-menu-body">
                <strong>{account.display_name}</strong><small>{role}</small>
                <button className="secondary" onClick={() => void signOut()} disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button>
                <button className="link" onClick={() => void signOut(true)} disabled={busy}>Sign out all devices</button>
                <ErrorText error={error}/>
              </div>
            </details>
          </div>
        </header>
        {(role === "admin" || role === "restaurant") && (
          <div className="page-heading">
            <h1>{section === sections[0][1] ? config.title : sections.find(([,id]) => id === section)?.[0]}</h1>
            {section === sections[0][1] && <p>{config.subtitle}</p>}
          </div>
        )}
        <View section={section} />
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
