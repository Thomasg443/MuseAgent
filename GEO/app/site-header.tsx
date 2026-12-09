"use client";

import type { useAuth } from "./auth";

/** Top bar shared by every page. */
export function SiteHeader({ auth }: { auth: ReturnType<typeof useAuth> }) {
  return (
    <header className="site-header">
      <a href="/" className="wordmark">NeuraLocus</a>
      <nav>
        <a href="/#about">About us</a>
        {auth.ready && auth.available && (auth.user ? (
          <>
            <a href="/dashboard">Dashboard</a>
            <span className="signed-in">{auth.user.email}</span>
            <button type="button" className="nav-button" onClick={auth.signOut}>Sign out</button>
          </>
        ) : (
          <button type="button" className="nav-button" onClick={auth.signIn}>Sign in</button>
        ))}
      </nav>
    </header>
  );
}
