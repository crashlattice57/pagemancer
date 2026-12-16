import { Section } from "../../components/Layout";

const tip = `Save a map before you leave home.`;

export default function Visit() {
  return <Section title="Before you go">
    <p>Check <strong>current conditions</strong> on the <a href="https://www.nps.gov/">National Park Service website</a> before choosing a route.</p>
    <ul>
      <li>{tip}</li>
      <li>Check which park entrances are open.</li>
      <li>Look up the forecast for your trailhead.</li>
    </ul>
  </Section>;
}
