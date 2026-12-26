import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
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

const configs = {
  admin: {
    title: "Operations centre",
    subtitle: "Manage accounts and monitor the delivery lifecycle.",
    nav: "Operations",
    sections: [["Overview", "overview"], ["Applications", "applications"], ["Orders", "orders"]],
    component: Admin,
  },
  restaurant: {
    title: "Kitchen console",
    subtitle: "Prepare orders, update your menu and coordinate pickups.",
    nav: "Kitchen",
    sections: [["Kitchen orders", "orders"], ["Sales analytics", "analytics"], ["Menu", "menu"], ["Promotions", "promotions"], ["Pickup location", "pickup"]],
    component: Restaurant,
  },
  customer: {
    title: "Your delivery workspace",
    subtitle: "Discover local kitchens and follow your orders.",
    nav: "Discover",
    sections: [["Explore", "explore"], ["Deals", "deals"], ["Your orders", "orders"]],
    component: Customer,
  },
  rider: {
    title: "Rider workspace",
    subtitle: "Manage offers, GPS and assigned deliveries.",
    nav: "Deliveries",
    sections: [["Current shift", "shift"], ["Incoming offers", "offers"], ["Planned route", "route"], ["Deliveries", "orders"]],
    component: Rider,
  },
};
function Dashboard({ role }: { role: Role }) {
  const { account, checking, logout } = useAuth();
  const navigate = useNavigate();
  const [activeSection, setActiveSection] = useState(() => window.location.hash.slice(1));
  useEffect(() => {
    const update = () => setActiveSection(window.location.hash.slice(1));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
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
      <aside className="sidebar">
        <Brand />
        <nav aria-label="Workspace">
          {config.sections.map(([label, id], index) => <a key={id} href={"#" + id}
            aria-current={activeSection === id || (!activeSection && index === 0) ? "location" : undefined}>{label}</a>)}
        </nav>
        <div className="identity">
          <span className="avatar">
            {account.display_name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <b>{account.display_name}</b>
            <small>{role}</small>
          </div>
        </div>
        <div className="session-actions">
          <button className="secondary" onClick={() => void signOut()} disabled={busy}>
            {busy ? "Signing out…" : "Sign out"}
          </button>
          <button className="link" onClick={() => void signOut(true)} disabled={busy}>Sign out all devices</button>
        </div>
        <ErrorText error={error} />
      </aside>
      <main id="main" tabIndex={-1} className="main">
        <header className="topbar">
          <span>{config.nav}</span>
          <span className="workspace-pill">{account.display_name}</span>
        </header>
        {(role === "admin" || role === "restaurant") && (
          <div className="page-heading">
            <h1>{config.title}</h1>
            <p>{config.subtitle}</p>
          </div>
        )}
        <View />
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
                  path={"/" + role}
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
