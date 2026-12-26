import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, json, request, type Account, type Session, type MfaChallenge, type PendingApproval, type EnrollmentOptions } from "./api";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

type Auth = {
  account: Account | null;
  checking: boolean;
  initialError: string | null;
  signIn: (input: object, register?: boolean) => Promise<Account | MfaChallenge | PendingApproval>;
  completeMfa: (challenge: MfaChallenge, code?: string) => Promise<Account>;
  logout: (all?: boolean) => Promise<void>;
  token: () => Promise<string>;
  api: <T>(path: string, options?: RequestInit) => Promise<T>;
};
const Context = createContext<Auth | null>(null);
export function useAuth() {
  const auth = useContext(Context);
  if (!auth) throw new Error("Auth provider missing");
  return auth;
}
export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [account, setAccount] = useState<Account | null>(null);
  const [checking, setChecking] = useState(true);
  const [initialError, setInitialError] = useState<string | null>(null);
  const session = useRef<{ value: Session; expiresAt: number } | null>(null);
  const refreshing = useRef<Promise<Session> | null>(null);
  const save = useCallback(
    (value: Session) => {
      if (
        session.current &&
        session.current.value.account.id !== value.account.id
      )
        client.clear();
      session.current = {
        value,
        expiresAt: Date.now() + value.expires_in * 1000,
      };
      setAccount(value.account);
      return value;
    },
    [client],
  );
  const clear = useCallback(() => {
    session.current = null;
    client.clear();
    setAccount(null);
  }, [client]);
  const refresh = useCallback(() => {
    if (refreshing.current) return refreshing.current;
    // Serialize cookie rotation across same-origin tabs when supported.
    const renew = () => request<Session>("/api/auth/refresh", json({}));
    const pending = (
      "locks" in navigator
        ? navigator.locks.request("tomato-refresh", renew)
        : renew()
    )
      .then(save)
      .catch((error) => {
        if (error instanceof ApiError && error.status === 401) clear();
        throw error;
      })
      .finally(() => {
        refreshing.current = null;
      });
    refreshing.current = pending;
    return pending;
  }, [clear, save]);
  useEffect(() => {
    void refresh()
      .catch((error) => {
        if (!(error instanceof ApiError && error.status === 401))
          setInitialError(error.message);
      })
      .finally(() => setChecking(false));
  }, [refresh]);
  const token = useCallback(async () => {
    if (!session.current || session.current.expiresAt - Date.now() < 20000)
      return (await refresh()).access_token;
    return session.current.value.access_token;
  }, [refresh]);
  const api = useCallback(
    async <T,>(path: string, options: RequestInit = {}) => {
      const send = (accessToken: string) =>
        request<T>(path, {
          ...options,
          headers: {
            ...options.headers,
            Authorization: "Bearer " + accessToken,
          },
        });
      const original = session.current?.value.account.id;
      const access = await token();
      if (original && original !== session.current?.value.account.id)
        throw new ApiError(
          401,
          "Account changed; retry in your current workspace",
        );
      try {
        return await send(access);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          const next = await refresh();
          if (original && next.account.id !== original)
            throw new ApiError(
              401,
              "Account changed; retry in your current workspace",
            );
          return send(next.access_token);
        }
        throw error;
      }
    },
    [refresh, token],
  );
  const signIn = useCallback(
    async (input: object, register = false) => {
      const value = await request<Session | MfaChallenge | PendingApproval>(
        register ? "/api/auth/register" : "/api/auth/login",
        json(input),
      );
      if ("mfa_required" in value || "approval_pending" in value) return value;
      client.clear();
      setInitialError(null);
      return save(value).account;
    },
    [client, save],
  );
  const completeMfa = useCallback(async (challenge: MfaChallenge, code?: string) => {
    let ticket = challenge.ticket;
    let response;
    if (challenge.mode === "enroll") {
      const enrollment = await request<EnrollmentOptions>("/api/auth/mfa/enroll", json({ ticket, code }));
      ticket = enrollment.ticket;
      response = await startRegistration({ optionsJSON: enrollment.options });
    } else {
      response = await startAuthentication({ optionsJSON: challenge.options });
    }
    const value = await request<Session>("/api/auth/mfa/verify", json({ ticket, response }));
    client.clear();
    setInitialError(null);
    return save(value).account;
  }, [client, save]);
  const logout = useCallback(async (all = false) => {
    if (refreshing.current) await refreshing.current.catch(() => {});
    if (all) await api("/api/auth/logout-all", json({}));
    else await request("/api/auth/logout", json({}));
    clear();
    setInitialError(null);
  }, [clear, api]);
  return (
    <Context.Provider
      value={{ account, checking, initialError, api, token, signIn, completeMfa, logout }}
    >
      {children}
    </Context.Provider>
  );
}
