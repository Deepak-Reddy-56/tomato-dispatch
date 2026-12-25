import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { request, type MfaChallenge } from "./api";
import { useAuth } from "./auth";
import { Brand, ErrorText } from "./components";

export function Login() {
  const { account, signIn, completeMfa, checking, initialError } = useAuth();
  const navigate = useNavigate();
  const config = useQuery({
    queryKey: ["signup-config"],
    queryFn: () => request<{ signup_enabled: boolean }>("/api/auth/config"),
  });
  const [register, setRegister] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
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
      const next = await signIn(register ? { ...values, age_confirmed: age_confirmed === "on" } : values, register);
      if ("mfa_required" in next) { setChallenge(next); return; }
      navigate("/" + next.role, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  if (checking)
    return (
      <div className="center-screen">
        <Brand />
        <p role="status">Checking your session…</p>
      </div>
    );
  if (account) return <Navigate to={"/" + account.role} replace />;
  return (
    <main className="login">
      <section className="login-art">
        <Brand />
        <div>
          <p className="eyebrow">FOOD, MOVING FORWARD</p>
          <h1>
            Good food.
            <br />
            Delivered better<span className="accent">.</span>
          </h1>
          <p>One platform for every step, from kitchen to doorstep.</p>
          <div className="login-flow">
            <span>Kitchen</span>
            <i />
            <span>Rider</span>
            <i />
            <span>Doorstep</span>
          </div>
        </div>
      </section>
      <section className="login-content">
        <div className="login-form">
          <Brand />
          <p className="eyebrow">YOUR TOMATO ACCOUNT</p>
          <h1>{challenge ? (challenge.mode === "enroll" ? "Set up your passkey" : "Verify your passkey") : register ? "Create your account" : "Welcome back."}</h1>
          {challenge ? (
            <form className="form" onSubmit={verify}>
              <p>{challenge.mode === "enroll" ? "Enter the one-time enrollment code issued privately by your administrator, then create a passkey." : "Use your device or security key to verify your identity."}</p>
              {challenge.mode === "enroll" && <label>Enrollment code<input name="code" type="password" required minLength={43} maxLength={43} autoComplete="off" /></label>}
              <button className="primary" disabled={busy}>{busy ? "Waiting for verification…" : challenge.mode === "enroll" ? "Create passkey" : "Verify passkey"}</button>
              <button type="button" className="link" disabled={busy} onClick={() => { setChallenge(null); setError(null); }}>Back to sign in</button>
            </form>
          ) : <>
          <p>
            {register
              ? "Create a customer account."
              : "Sign in to your assigned workspace."}
          </p>
          <form className="form" onSubmit={submit} key={String(register)}>
            {register && (
              <label>
                Name
                <input
                  name="display_name"
                  autoComplete="name"
                  maxLength={100}
                  required
                />
              </label>
            )}
            <label>
              Email
              <input
                name="email"
                type="email"
                autoComplete="username"
                maxLength={254}
                required
                placeholder="you@example.com"
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={register ? "new-password" : "current-password"}
                minLength={register ? 12 : 1}
                maxLength={128}
                required
                placeholder={
                  register ? "At least 12 characters" : "Enter your password"
                }
              />
            </label>
            {register && <label className="age-confirmation"><input type="checkbox" name="age_confirmed" required /> I confirm I am 18 years of age or older.</label>}
            <ErrorText error={error ?? initialError} />
            <button className="primary" disabled={busy}>
              {busy
                ? "Please wait…"
                : register
                  ? "Create customer account"
                  : "Sign in →"}
            </button>
          </form>
          {config.data?.signup_enabled && (
            <button
              className="link"
              onClick={() => {
                setRegister(!register);
                setError(null);
              }}
            >
              {register
                ? "Already have an account? Sign in"
                : "New customer? Create an account"}
            </button>
          )}
          </>}
        </div>
      </section>
    </main>
  );
}
