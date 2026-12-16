"use client";

import { useState } from "react";
import { parks } from "../lib/parks";

export default function ParkFinder() {
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState(true);
  const matches = parks.filter(park =>
    [park.name, park.state].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  );
  return <>
    <input type="search" aria-label="Filter parks" placeholder="Park or state" value={query}
      onChange={event => setQuery(event.target.value)} />
    <button type="button" onClick={() => setDetails(!details)}>
      {details ? "Hide park areas" : "Show park areas"}
    </button>
    <div className="grid">
      {matches.map(park => <article key={park.name}>
        <h2>{park.name}</h2>
        <small>{park.state}</small>
        <p>{park.summary}</p>
        <p>{`${park.name} became a national park in ${park.established}.`}</p>
        {details && <p>{park.area}</p>}
        <a href={"/parks/" + park.name.toLowerCase()}>Explore {park.name}</a>
      </article>)}
    </div>
    {!matches.length && <p>No parks match your search.</p>}
  </>;
}
