# Three Parks

Each sample runs the same national park guide at `/`, `/parks` and `/visit`. The Next.js sample adds a sitemap and three park pages that share one template.

| Folder | Site | Port |
| --- | --- | --- |
| vite-react | React and TypeScript with React Router | 4721 |
| astro | Astro pages with a Markdown trip checklist | 4722 |
| next-app | Next.js App Router with a button to show or hide park areas | 4723 |
| vite-vue | Vue 3 and TypeScript with Vue Router | 4726 |
| sveltekit | SvelteKit and TypeScript with Svelte 5 | 4727 |

Open a terminal in the sample folder. Run `npm ci`, then `npm run dev`. Open the local address on the port above. Press Ctrl+C to stop the server.

Run `npm run build` to check a production build. To try the editor, run the [setup wizard](../docs/setup.md) in a separate copy of the sample.

On the Next.js sample, open the Yellowstone page and edit “Planning a visit”. The same heading appears on the Yosemite and Zion pages. Review the list of affected pages before publishing.

The Astro sample includes a local Node 24 runtime. The npm scripts pick it up automatically.

Park areas are rounded. The figures come from the National Park Service guides for [Yellowstone](https://www.nps.gov/yell/planyourvisit/parkfacts.htm), [Yosemite](https://www.nps.gov/articles/000/stratotype-inventory-yosemite-national-park-california.htm) and [Zion](https://www.nps.gov/zion/getinvolved/upload/ParkProfile_2024-web.pdf).
