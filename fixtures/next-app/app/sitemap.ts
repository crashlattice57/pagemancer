import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { parks } from "../lib/parks";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const incoming = await headers();
  const scheme = incoming.get("x-forwarded-proto") === "https" ? "https" : "http";
  const origin = new URL(process.env.SITE_URL || scheme + "://" + incoming.get("host"));
  const paths = ["/", "/parks", "/visit", ...parks.map(park => "/parks/" + park.name.toLowerCase())];
  return paths.map(path => ({ url: new URL(path, origin).href }));
}
