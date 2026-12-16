import { Link } from "react-router-dom";
import site from "../content/site.json";
import type { ReactNode } from "react";

export function Header() {
  return <header>
    <Link to="/">{site.name}</Link>
    <nav aria-label="Main navigation">
      <Link to="/parks">The parks</Link>
      <Link to="/visit">Plan your visit</Link>
    </nav>
  </header>;
}

export function Footer() {
  return <footer>{site.footer}</footer>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h1>{title}</h1>{children}</section>;
}
