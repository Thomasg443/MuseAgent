"use client";

import { useEffect, useState } from "react";

/**
 * Cognito hosted-login sign-in (authorization code flow with PKCE), no SDK needed.
 * `/config.json` is written by the CDK deploy; for `npm run dev`, copy it to `public/config.json`.
 */

type AuthConfig = { authDomain: string; clientId: string };
export type User = { email: string };

const TOKEN_KEY = "geo.idToken";
const VERIFIER_KEY = "geo.pkceVerifier";
const STATE_KEY = "geo.pkceState";

const redirectUri = () => `${window.location.origin}/`;

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function challengeFor(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Reads the claims we need from an ID token. The token came straight from Cognito over HTTPS. */
function userFromToken(token: string): User | null {
  try {
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return null;
    return { email: claims.email ?? "" };
  } catch {
    return null;
  }
}

async function loadConfig(): Promise<AuthConfig | null> {
  try {
    const res = await fetch("/config.json", { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return data.authDomain && data.clientId ? data : null;
  } catch {
    return null;
  }
}

/** Exchanges `?code=` from the login redirect for tokens, then cleans the URL. */
async function completeSignIn(config: AuthConfig): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (!code) return null;

  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  const expectedState = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  window.history.replaceState(null, "", window.location.pathname);
  if (!verifier || params.get("state") !== expectedState) return null;

  const res = await fetch(`${config.authDomain}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      code,
      redirect_uri: redirectUri(),
      code_verifier: verifier,
    }),
  });
  if (!res.ok) return null;
  const tokens = await res.json();
  return typeof tokens.id_token === "string" ? tokens.id_token : null;
}

export function useAuth() {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      const cfg = await loadConfig();
      setConfig(cfg);
      if (cfg) {
        const fresh = await completeSignIn(cfg);
        if (fresh) sessionStorage.setItem(TOKEN_KEY, fresh);
        const token = sessionStorage.getItem(TOKEN_KEY);
        const current = token ? userFromToken(token) : null;
        if (!current) sessionStorage.removeItem(TOKEN_KEY);
        setUser(current);
        setToken(current ? token : null);
      }
      setReady(true);
    })();
  }, []);

  async function signIn() {
    if (!config) return;
    const verifier = randomString();
    const state = randomString();
    sessionStorage.setItem(VERIFIER_KEY, verifier);
    sessionStorage.setItem(STATE_KEY, state);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri(),
      scope: "openid email profile",
      state,
      code_challenge_method: "S256",
      code_challenge: await challengeFor(verifier),
    });
    window.location.assign(`${config.authDomain}/oauth2/authorize?${query}`);
  }

  function signOut() {
    sessionStorage.removeItem(TOKEN_KEY);
    setUser(null);
    setToken(null);
    if (!config) return;
    const query = new URLSearchParams({ client_id: config.clientId, logout_uri: redirectUri() });
    window.location.assign(`${config.authDomain}/logout?${query}`);
  }

  /** `token` is the Cognito ID token, sent to /api/reports in the x-id-token header. */
  return { user, token, ready, available: config !== null, signIn, signOut };
}
