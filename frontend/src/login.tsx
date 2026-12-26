import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { request, type MfaChallenge } from "./api";
import { useAuth } from "./auth";
import { Brand, ErrorText } from "./components";

const registrationRoles = [
  { id: "customer", label: "Order food", detail: "Discover kitchens and track delivery" },
  { id: "restaurant", label: "Restaurant", detail: "Join Tomato as a kitchen partner" },
  { id: "rider", label: "Deliver food", detail: "Receive offers and deliver orders" },
] as const;
type RegistrationRole = (typeof registrationRoles)[number]["id"];

function PasswordField({ register }: { register: boolean }) {
  const [visible, setVisible] = useState(false);
  return <label htmlFor="account-password">
    Password
    <span className="password-field">
      <input id="account-password" name="password" type={visible ? "text" : "password"}
        autoComplete={register ? "new-password" : "current-password"}
        minLength={register ? 12 : 1} maxLength={128} required
        placeholder={register ? "At least 12 characters" : "Enter your password"} />
      <button className="password-toggle" type="button"
        aria-label={visible ? "Hide password" : "Show password"}
        onClick={() => setVisible(value => !value)}>
        <span className={"eye " + (visible ? "eye-visible" : "")} aria-hidden="true" />
      </button>
    </span>
  </label>;
}

export function Login() {
  const { account, signIn, completeMfa, checking, initialError } = useAuth();
  const navigate = useNavigate();
  const config = useQuery({
    queryKey: ["signup-config"],
    queryFn: () => request<{ signup_enabled: boolean }>("/api/auth/config"),
  });
  const [register, setRegister] = useState(false);
  const [role, setRole] = useState<RegistrationRole>("customer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [pendingApproval, setPendingApproval] = useState(false);
  function reset() {
    setRegister(false);
    setPendingApproval(false);
    setChallenge(null);
    setError(null);
  }
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    try {
      const next = await completeMfa(challenge, code);
      navigate("/" + next.role, { replace: true });
    } catch {
      setChallenge(null);
      setError(new Error("Passkey verification did not complete. Sign in again."));
    } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { age_confirmed, ...values } = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const next = await signIn(register ? { ...values, role, age_confirmed: age_confirmed === "on" } : values, register);
      if ("mfa_required" in next) { setChallenge(next); return; }
      if ("approval_pending" in next) { setPendingApproval(true); return; }
      navigate("/" + next.role, { replace: true });
    } catch (err) {
      setError(err);
    } finally { setBusy(false); }
  }
  if (checking) return <div className="center-screen"><Brand /><p role="status">Checking your session…</p></div>;
  if (account) return <Navigate to={"/" + account.role} replace />;

  return <main className="login">
    <section className="login-art">
      <Brand />
      <div className="login-art-copy">
        <h1>Good food.<br />Good company.</h1>
        <p>From your favourite kitchen to your doorstep, with every delivery in sight.</p>
      </div>
      <div className="login-art-bottom"><span>Fresh from the kitchen.</span><span>Delivered with care.</span></div>
    </section>
    <section className="login-content">
      <div className="login-form">
        <Brand />
        {pendingApproval ? <>
          <h1>Application received.</h1>
          <p>Your restaurant account is awaiting administrator approval. Once approved, sign in using the email and password you just created.</p>
          <button className="primary" onClick={reset}>Back to sign in</button>
        </> : challenge ? <>
          <h1>{challenge.mode === "enroll" ? "Set up your passkey" : "Verify your passkey"}</h1>
          <form className="form" onSubmit={verify}>
            <p>{challenge.mode === "enroll" ? "Enter the one-time enrollment code issued privately by your administrator, then create a passkey." : "Use your device or security key to verify your identity."}</p>
            {challenge.mode === "enroll" && <label>Enrollment code<input name="code" type="password" required minLength={43} maxLength={43} autoComplete="off" /></label>}
            <ErrorText error={error} />
            <button className="primary" disabled={busy}>{busy ? "Waiting for verification…" : challenge.mode === "enroll" ? "Create passkey" : "Verify passkey"}</button>
            <button type="button" className="link" disabled={busy} onClick={reset}>Back to sign in</button>
          </form>
        </> : <>
          <h1>{register ? "Join Tomato." : "Welcome back."}</h1>
          <p>{register ? "Choose how you want to use Tomato." : "Sign in to continue."}</p>
          {register && <fieldset className="role-picker">
            <legend>Account type</legend>
            {registrationRoles.map(option => <label key={option.id} className={role === option.id ? "role-option selected" : "role-option"}>
              <input type="radio" name="registration-role" value={option.id} checked={role === option.id} onChange={() => setRole(option.id)} disabled={busy} />
              <span><strong>{option.label}</strong><small>{option.detail}</small></span>
            </label>)}
          </fieldset>}
          <form className="form" onSubmit={submit} key={String(register)}>
            {register && <label>{role === "restaurant" ? "Restaurant name" : "Name"}<input name="display_name" autoComplete={role === "restaurant" ? "organization" : "name"} maxLength={100} required /></label>}
            <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required placeholder="you@example.com" /></label>
            <PasswordField register={register} />
            {register && <>
              <label className="age-confirmation"><input type="checkbox" name="age_confirmed" required /> I confirm I am 18 years of age or older.</label>
              {role === "restaurant" && <p className="muted small">An administrator must approve your application before you can sign in.</p>}
            </>}
            <ErrorText error={error ?? initialError} />
            <button className="primary" disabled={busy}>{busy ? "Please wait…" : register ? role === "restaurant" ? "Submit application" : "Create " + role + " account" : "Sign in"}</button>
          </form>
          <div className="signup-footer">
            {register ? <><span>Already have an account?</span> <button className="link" disabled={busy} onClick={reset}>Sign in</button></> :
              config.data?.signup_enabled ? <><span>Don't have an account?</span> <button className="link" disabled={busy} onClick={() => { setRegister(true); setError(null); }}>Create an account</button></> :
              config.isPending ? <span>Checking registration availability…</span> :
              config.isError ? <button className="link" onClick={() => void config.refetch()}>Retry registration availability</button> :
              <span>New account registration is currently closed.</span>}
          </div>
        </>}
      </div>
    </section>
  </main>;
}
