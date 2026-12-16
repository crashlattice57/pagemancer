import { useState } from "react";
import { parks } from "./data/parks";
import { Section } from "./components/Layout";

export default function Parks() {
  const [query, setQuery] = useState("");
  const matches = parks.filter(park =>
    [park.name, park.state].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  );
  return <Section title="Explore the parks">
    <input type="search" aria-label="Filter parks" placeholder="Park or state" value={query}
      onChange={event => setQuery(event.target.value)} />
    <button type="button" onClick={() => setQuery("")}>Clear search</button>
    <div className="grid">
      {matches.map(park => <article key={park.name}>
        <h2>{park.name}</h2>
        <small>{park.state}</small>
        <p>{park.summary}</p>
        <p>{`${park.name} became a national park in ${park.established}.`}</p>
        <p>{park.area}</p>
        <a href={park.url}>Official park guide</a>
      </article>)}
    </div>
    {!matches.length && <p>No parks match your search.</p>}
  </Section>;
}
