import Link from "next/link";
import site from "../lib/site.json";
import type { ReactNode } from "react";

export function Header() {
  return <header>
    <Link href="/">{site.name}</Link>
    <nav aria-label="Main navigation">
      <Link href="/parks">The parks</Link>
      <Link href="/visit">Plan your visit</Link>
    </nav>
  </header>;
}

export function Footer() {
  return <footer>{site.footer}</footer>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h1>{title}</h1>{children}</section>;
}
