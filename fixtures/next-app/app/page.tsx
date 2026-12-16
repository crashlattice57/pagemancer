import Link from "next/link";
import site from "../lib/site.json";

export default function Home() {
  return <>
    <h1>Geysers, granite and sandstone</h1>
    <p>{site.tagline}</p>
    <img src="/images/valley.svg" alt="A river winds between pine trees and sunlit cliffs" />
    <h2>Where would you start?</h2>
    <p>Watch <strong>Old Faithful</strong> erupt in Yellowstone, or <Link href="/parks">compare the parks</Link> to find a valley or canyon to explore.</p>
    <Link className="button" href="/visit">Plan your visit</Link>
  </>;
}
