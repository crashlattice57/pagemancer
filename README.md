# Pagemancer

Pagemancer lets you click the words and pictures on a website built with code and change them. Review the edit, publish, and it is saved to the site's own files in Git. It works with Next.js, Astro, SvelteKit, Vite and plain HTML, and with Eleventy pages written in Markdown.

Start it in your site's folder:

```sh
npx pagemancer
```

[Website](https://pagemancer.com) · [Docs](https://pagemancer.com/docs/) · [Try editing a page](https://pagemancer.com), no sign-up needed

![Pagemancer: a client edits a heading and one line changes in index.html](https://pagemancer.com/static/og.png)

## Try it on your site

You need Git and Node.js 20 or newer. In your site's folder:

```sh
npx pagemancer
```

It works out what the site is built with, starts it, and opens the editor in your browser. Choose a password and click the words you want to change. Your site's files stay as they are until you press Publish, and nothing leaves your computer. Press Ctrl+C to stop the editor and the site together.

npx can go on using a copy it already has. `npx pagemancer@latest` gets the newest release, and so does `npx https://pagemancer.com/get`, which downloads it from GitHub.

<!-- systems -->
Linux, macOS and Windows are supported. On Windows, install [Git for Windows](https://git-scm.com/downloads/win) first.

When a command can't go on, it stops with one sentence that says what is wrong and what to do next. `npx pagemancer help` lists the commands, and `npx pagemancer help serve` shows the options of one.

## Put it on your live site

```sh
npx pagemancer setup
```

Setup finds your framework and host, lists every file it would add, and asks before writing. Next.js gets one route. HTML, Vite, Astro, Gatsby and Eleventy sites on Vercel, Netlify and Cloudflare Pages get a small function. Setup then shows the settings to copy into your host, with a link that fills in GitHub's token form.

Commit the new files, push, and open `/pagemancer` on your site. The [setup guide](docs/setup.md) covers every step and the other hosts.

### Or hand it to your coding agent

Paste this into Claude Code, Codex or Cursor:

```text
Set up Pagemancer on this website so the owner can edit it at /pagemancer.
1. Read https://github.com/crashlattice57/pagemancer/blob/main/docs/setup.md
2. Run: npx pagemancer@latest doctor --json
3. Tell me what it found and which host it will use. Fix anything listed under blockers.
4. Run the same command with "setup --yes" in place of "doctor --json". Show me the files it made.
   Exit status 1 means something has to be fixed first. Status 2 means nothing was written because --yes was missing.
5. Tell me which three environment variables to add on my host. Do not make up or print their values.
6. Do not commit or deploy until I say so.
```

## What the owner gets

On a site with [editable components](docs/modules.md#make-a-component-editable), click a form or schedule to change its defaults, choices and labels. Preview the result on the page, try it in Browse mode and publish when ready.

Use **Arrange** on pages with [movable sections](docs/modules.md#let-editors-arrange-sections). The page zooms out so you can drag a section from top to bottom in one move, on the page or in a compact list. The site keeps the original order until you publish.

Plain HTML supports all the tools below. On framework sites, use the [page finder](docs/discovery.md) and [shared content review](docs/shared-content.md) to edit existing pages.

- Click to edit on the live page: text, links, buttons, pictures, picture descriptions.
- Pages: add a page from a copy of an existing one, hide a page from Google, delete a page, change a page's address. Blog posts and other groups of pages.
- Upkeep done for you: `sitemap.xml` is kept current on every publish. When a page's address changes, links to it are updated and the old address sends visitors to the new one (a redirect in `vercel.json` or `_redirects`, or a small forwarding page where the host has neither).
- Sections: move up or down, copy, remove.
- Images and files: upload, replace, see where each one is used. Large photos are made web sized.
- Google and sharing: page name, description and the picture shown when the page is shared, with a preview of the search result.
- Review before publishing: every change listed as before and after, each one can be held back or thrown away.
- History: every publish with who made it and what changed, and one press to take it back.
- People: owners and editors, invited by link. Editors can be limited to words and pictures.
- Ask for a change: a note to the developer for the things the page cannot change by itself.
- A phone layout. We tested it at phone width in Chrome and haven't checked it on a physical phone yet.

## How code and the editor stay in step

The site's files in Git are the only copy of the content.

- A visual edit changes only the text that was edited. Comments and everything around it stay byte for byte the same. In a component, text written over several source lines is saved on one line. In Markdown, only the lines that change are rewritten.
- Every publish is one Git commit under the name of the person who made it. If other website files in the folder changed outside the editor, they are saved first, in a separate commit named "Code update". The message of a publish ends with two lines, `Site-Admin: <email>` and, from 0.9.0, `Published-with: Pagemancer <version>`. To leave the second one out, set `"git": { "publishedWith": false }` in the settings file or start with `--no-published-with`.
- When a publish is saved but can't reach the Git remote, the editor says so and sends it again by itself. If a developer changed the same lines in the meantime, the owner's change is kept and the editor asks for a developer to bring the two together.
- A code change shows up in the editor the next time a page is opened. If someone was in the middle of editing that file, their changes are carried over to the new version. If both changed the same words, the editor shows both and asks which to keep.
- History lists code changes and visual edits in one timeline.

Notes for coding agents that work on a site with this installed are in [docs/for-coding-agents.md](docs/for-coding-agents.md).

## What it works with

| The site is built with | How editing works | Tried on |
| --- | --- | --- |
| Plain HTML files | Full editor: text, pictures, sections, pages | Two real sites and the sample in `fixtures/static-html` |
| Next.js | Click to edit on the running page. Finds the text in components, data files, JSON, Markdown and MDX | `fixtures/next-app`, a local copy of a production site with about 170 pages, and one live site |
| Vite with React (what Lovable and Bolt export) | Same | `fixtures/vite-react` and seven public projects made with Lovable and Bolt |
| Astro | Same, including front matter and content files | `fixtures/astro` |
| Vite with Vue | Same, including text passed to a child component and lists written in the page | `fixtures/vite-vue` |
| SvelteKit | Same | `fixtures/sveltekit` |
| Eleventy | Click to edit text in Markdown files, titles in YAML front matter and words in data files. Words in Nunjucks and Liquid templates can't be changed yet, and clicking them names the template when it can be found | Eleventy's own starter, `eleventy-base-blog` |
| Nuxt, Remix, Gatsby | Same text finder. Covered by unit tests, not yet by a full site | |

On sites built from components, owners can edit words, links, pictures and page names. They can also:

- Click a card, list item or section and copy, move or remove it. Copies start with the same look, ready for new words.
- Make a new page from an existing one. It stays a private draft in that browser until it is published.
- Delete a page, and bring it back from History.

Each of these becomes a small edit to the site's own files, shown for review before it goes live. Parts that the code decides to show or hide, and lists that come from a database, still need a developer.

Owners can also adjust the site's look, as far as the site names its values. **Design**, in the editor's top bar, opens a strip of dials under the page: colors, fonts, spacing, corner roundness and motion timings. A dial exists for each value the stylesheet sets once as a CSS variable on `:root`, or in a Tailwind `@theme` block, and the open page shows. Dragging a dial changes the page at once. Tapping something on the page brings up the dials that change it, and **Hold to see before** shows the published page while you press it. A changed dial is an unpublished change like any other. **Review and publish** lists it as, for example, "Brand color" with the old and the new value. Publishing writes the new value in the form the site already uses, as one changed line in the stylesheet, and History can undo it. On a site with a dark set of values, the dials change whichever set the page is showing.

A value written straight into a rule gets no dial. Neither does a shadow, a color that only shows while something is pointed at, a value in a page's own style block, or a font the page doesn't already load. A site with no such variables gets a short note that says what to ask its developer for. Layout stays in the code, and only owners see **Design**. **Hold still**, beside it, pauses a page's animations and smooth scrolling while anyone edits.

Some text can't be changed by clicking, such as content that comes from a database or another service, and wording the code builds from scratch. Click it and the editor says what it found, with the file and line when there is one, and offers "Ask for a change". In a sentence the code fills a name or a number into, you can change the words around it. To see how much of each page can be changed before you hand a site over, run `npx pagemancer doctor --url` with the site's address.

## Where it runs

| Hosting | What you add | Where changes are saved |
| --- | --- | --- |
| Your own server, a VPS or Docker | `npx pagemancer serve` beside the web server, or the container in `Dockerfile` | The site folder on disk, as Git commits. Can also push to a remote |
| Vercel, static site | One function file and two lines in `vercel.json`. `npx pagemancer setup` writes both | GitHub |
| Next.js, on any host | One route file | GitHub, or the folder on disk when the server has one |
| A site with its own Node server, for example in a container rebuilt from Git | Three lines in the server, using `pagemancer/node` | GitHub |
| Static hosting without functions | `npx pagemancer shell` on the site and `npx pagemancer hub` on a server | GitHub or a Git folder on the hub server |
| Netlify Functions, Cloudflare Pages | A function using `pagemancer/web`. `npx pagemancer setup` writes it | GitHub |
| Deno, Bun | `pagemancer/web` (untested) | GitHub |

On December 15, 2026, with an early version, a hosted Next.js sample saved changes to GitHub, rebuilt after a publish and undid a heading change while keeping a later edit to another page. We ran its publish and undo again on 0.8.3. The static Vercel integration used a local stand-in. Netlify and Cloudflare Pages each ran a plain HTML site on a real deployment that saved to GitHub: owner setup, a published heading and an undo. The static shell and hub ran on separate local servers. A site with its own Node server, rebuilt from Git on a hosting server, published a heading change and took it back on that same early version. We haven't repeated the publish and undo there since. The Docker container runs beside a live site on a server, saving to a Git folder and pushing each publish.

[What works today](docs/status.md) lists how each framework and host was tested, the known limits and where to get help.

Step by step for each: [docs/install.md](docs/install.md). Every setting: [docs/settings.md](docs/settings.md). A settings file with a misspelled or unknown setting stops the command with a message that names it.

## Sign-in and safety

- Passwords are stored hashed (scrypt). Sessions use signed cookies or a signed token when the hub is on another address. Invites and password resets are one-time links that stop working after 72 hours.
- Six wrong passwords lock that sign-in for 15 minutes. Tries on one account from many addresses lock it too, except in a browser its owner has used before.
- The first account needs a setup code that only the person installing it can see.
- The admin can write pages, the text it found in source files, and media files. It refuses to write settings files, server code or anything outside the site.
- The server compares every file an editor publishes with the saved one. Only an owner can publish changes beyond the wording, or links and HTML that could run code.
- Pagemancer won't start keeping sign-ins in a public GitHub repository.
- Tracking scripts are switched off inside the editor so editing does not count as visits.

## Working on this project

See [Contributing](CONTRIBUTING.md) for the release check and [Extending Pagemancer](docs/modules.md) for the framework, storage, sign-in and host interfaces. [SECURITY.md](https://github.com/crashlattice57/pagemancer/blob/main/SECURITY.md) explains what the owner and editor roles protect.

```sh
npm ci
npm run check          # build, types and tests
npm run release:check  # also install and verify the archive
```

`fixtures/` holds the same small site built several ways for trying changes. `scripts/try-vercel.mjs` runs a static site the way Vercel would, on your machine.

## License

MIT. See [LICENSE](LICENSE). The admin carries the Inter and Geist Mono typefaces inside its stylesheet. Both are under the SIL Open Font License, and the distribution includes their licenses with the other bundled notices in `dist/THIRD_PARTY_NOTICES.txt`.
