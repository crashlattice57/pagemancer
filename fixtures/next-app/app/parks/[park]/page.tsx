import { notFound } from "next/navigation";
import { parks } from "../../../lib/parks";

export function generateStaticParams() {
  return parks.map(park => ({ park: park.name.toLowerCase() }));
}

export default async function ParkPage({ params }: { params: Promise<{ park: string }> }) {
  const { park } = await params;
  const place = parks.find(entry => entry.name.toLowerCase() === park);
  if (!place) notFound();
  return <article>
    <h1>{place.name}</h1>
    <small>{place.state}</small>
    <p>{place.summary}</p>
    <h2>Planning a visit</h2>
    <p>Check the park guide for road closures and trail conditions before leaving home.</p>
    <a href={place.url}>Visit the National Park Service</a>
  </article>;
}
