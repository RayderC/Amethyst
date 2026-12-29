"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { siteConfig as defaults } from "../../lib/siteConfig";
import TabBar from "./TabBar";

export default function Navigation() {
  const pathname = usePathname() ?? "";
  const [isAdmin, setIsAdmin] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [siteName, setSiteName] = useState(defaults.name);
  const [priv, setPriv] = useState(false);

  useEffect(() => {
    fetch("/api/user")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setIsLoggedIn(true);
        if (data?.isAdmin) setIsAdmin(true);
      })
      .catch(() => {});

    fetch("/api/site-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (data?.name) setSiteName(data.name); setPriv(data?.site_mode === "private"); })
      .catch(() => {});
  }, []);

  return (
    <>
    <nav className="nav">
      <div className="nav-inner">
        <Link href="/" className="nav-logo">{siteName}</Link>

        <div className="nav-links">
          {!priv && <Link href="/" className={`nav-link${pathname === "/" ? " active" : ""}`}>Home</Link>}
          {(!priv || isLoggedIn) && <Link href="/projects" className={`nav-link${pathname.startsWith("/projects") ? " active" : ""}`}>Projects</Link>}
          {isLoggedIn && (
            <Link href="/hub" className={`nav-link${pathname.startsWith("/hub") ? " active" : ""}`}>Hub</Link>
          )}
          {isAdmin && <Link href="/assistant" className={`nav-link${pathname.startsWith("/assistant") ? " active" : ""}`}>Assistant</Link>}
          {isAdmin && (
            <Link href="/dashboard" className={`nav-link${pathname.startsWith("/dashboard") ? " active" : ""}`}>
              Dashboard
            </Link>
          )}
          {isLoggedIn && <Link href="/account" className={`nav-link${pathname === "/account" ? " active" : ""}`}>Account</Link>}
        </div>

        <div className="nav-actions" />
      </div>
    </nav>

    <TabBar tabs={[
      ...(!priv ? [{ label: "Home", icon: "home", href: "/", active: pathname === "/" }] : []),
      ...(!priv || isLoggedIn ? [{ label: "Projects", icon: "box", href: "/projects", active: pathname.startsWith("/projects") }] : []),
      ...(isLoggedIn ? [{ label: "Hub", icon: "grid", href: "/hub", active: pathname.startsWith("/hub") }] : []),
      ...(isAdmin ? [{ label: "Assistant", icon: "spark", href: "/assistant", active: pathname.startsWith("/assistant") }] : []),
      ...(isAdmin ? [{ label: "Dashboard", icon: "gauge", href: "/dashboard" }] : []),
      ...(isLoggedIn ? [{ label: "Account", icon: "user", href: "/account", active: pathname === "/account" }] : []),
    ]} />
    </>
  );
}
