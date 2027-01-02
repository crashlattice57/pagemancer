# What works today

What Pagemancer has been run on, how each part was tested, and what it can't do yet.

## Free browser editor

Open the [browser editor](https://pagemancer.com/file/) with a website folder, ZIP or single page. You can also try the sample. A website address alone won’t work. Your edits stay on this device. Download them before closing the tab.

We checked the browser editor in Chrome on Linux at phone, tablet and desktop widths. We also tapped and edited the sample page at phone size in Safari’s browser engine on Linux. We haven’t tested it on physical phones or in Firefox. Plain HTML pages can show a preview with local pictures and styles. Scripts stay off. For components and Markdown, you’ll see the content without the full layout.

You need access to your host to [put changes online](setup.md#update-a-plain-html-site-with-a-hosting-file-manager). For plain HTML sites, you can prepare separate update and restore ZIPs. You still replace the files yourself.

The sections below cover the installed Git editor.

## Frameworks

| The site is built with | What you can edit |
| --- | --- |
| Plain HTML | Text, links, pictures, page names and descriptions. Sections can be moved, copied and removed. Pages can be added, deleted, hidden from Google or given a new address |
| Next.js | Text, links, pictures and page names, in components, data files, JSON, Markdown and MDX. Cards, list items and sections can be copied, moved and removed. Pages can be added from a copy and deleted |
| Astro | The same as Next.js, including front matter and content files |
| SvelteKit | The same as Next.js |
| Vite with React | The same as Next.js |
| Vite with Vue | The same as Next.js, including text passed to a child component and lists written in the page |
| Eleventy | Text in Markdown files, titles in YAML front matter, and words in data files such as `_data/metadata.js`. Markdown pages can be copied to a new address and deleted. Words written in Nunjucks or Liquid templates can't be changed yet. Clicking them names the template when Pagemancer can tell which one it is |

Each of these has been edited and published on a [sample site](https://github.com/crashlattice57/pagemancer/blob/main/fixtures/README.md).

Lovable and Bolt export Vite with React. On December 30, 2026, we ran the editor on seven public projects made with them, four from Lovable and three from Bolt, on Linux. On each one we published a heading and one more piece of text, such as a paragraph, a button, a list item or a heading on a second page. Each edit was saved as a commit that changed only that text, and undo put the file back exactly. A paragraph written over two source lines was saved on one. On one project the first publish also saved a `package-lock.json` that had never been committed (see Known limits). Those runs found the problems fixed in 0.10.1, and we ran three of the projects again on that version. The projects came from GitHub, not from a fresh download, and none of them needs a sign-in or a database to show its pages.

Eleventy was tested on December 24, 2026, with Eleventy 3.1.8 and a fresh copy of its own starter, [eleventy-base-blog](https://github.com/11ty/eleventy-base-blog). **Pages** listed all 13 pages by their own titles: the home page, About, the archive, five posts, the tags page and four tag pages. Editing a paragraph of a post opened from that list published one commit that changed one line of `content/blog/secondpost.md`. Changing the site's name in the header published one line of `_data/metadata.js`. Clicking the footer named the template it is in, `_includes/layouts/base.njk`.

Nuxt, Remix and Gatsby use the same way of finding text. Automated tests cover them, and a full site has not been tried yet.

## Colors, fonts and spacing

On a site built from components, an owner can open **Design** in the editor and adjust the values the site's stylesheet names as variables: colors, fonts, spacing, corner roundness and motion timings. A value written straight into a rule gets no dial, and plain HTML sites don't have the dials yet.

We ran it in Chrome on Linux, at phone and desktop widths, on the Vite with React sample. A color was dragged and the page followed it, tapping the button brought up the dials that change it, and the publish was one commit with one changed line in the stylesheet. Undo put the line back. On a copy of the sample with a dark set of values, a publish changed only the line in the dark block.

**Hold still** was run on one animated Next.js site that uses GSAP and Lenis. The page stopped moving, and clicking and editing still worked.

We ran the dials and **Hold still** again on January 2, 2027, in Firefox and in Safari's engine (WebKit) on Linux, and by touch at iPhone and Pixel size.

Not tried yet: a physical phone, Safari on a Mac, and the other samples, which name no variables. Colors written as `oklch()` or as bare HSL numbers, easing choices and a dark set switched by a `.dark` class are covered by automated tests only.

## Browsers

On January 2, 2027, we ran the live editor from start to finish in Chrome, Firefox and Safari's engine (WebKit) on Linux, and by touch at iPhone size in WebKit and at Pixel size in Chrome. Each run changed a sentence and a price, opened words that can't be changed and the list of them, published, and undid the publish. Each publish changed exactly the two lines it should have. The editor for plain HTML sites was tapped and typed in at both phone sizes.

The same day it ran in Apple's own Safari: Safari 27.2 on a [Mac](https://github.com/crashlattice57/pagemancer/actions/runs/53317571010), and Safari 26.5 in Apple's [iPhone 17 Pro simulator](https://github.com/crashlattice57/pagemancer/actions/runs/53337595244). On a React site and a plain HTML site it created the first account, opened a heading, changed it, published one line and undid it to the byte. On the React site it also moved a color dial and put it back. On the iPhone a swipe scrolled the page and opened nothing.

We also typed on the iPhone's [own on-screen keyboard](https://github.com/crashlattice57/pagemancer/actions/runs/53357722373) in the same simulator, one key at a time. On both sites the account was created, a heading was changed and the change was published that way. The page kept its size, and **Done** stayed in view above the keyboard.

One limit of the Mac run: the Mac it ran on draws no web pages in Safari, so it proves the steps there and not the look.

Not tried yet: a physical phone.

## Where it runs

| Hosting | How it was tested |
| --- | --- |
| Your own server or Docker | Run on a real deployment |
| Next.js, with one route | Run on a real deployment |
| A site with its own Node server | Run on a real deployment, with an early version |
| Vercel, static site | Run against a local stand-in |
| Netlify | Run on a real deployment, with a plain HTML site |
| Cloudflare Pages | Run on a real deployment, with a plain HTML site |
| Static hosting, with the hub on a server | Run against a local stand-in |
| Deno and Bun | Not run |

"This machine" is the Linux computer Pagemancer is developed on. A local stand-in is a server on that computer that behaves the way the host does. With Netlify Dev and Cloudflare’s Wrangler running locally, we installed the editor twice, created an owner, checked the sign-in page, published an edit, read History and undid the change. Both required sign-in for private pages. Netlify used regular functions with edge functions off. For Vercel we ran the same checks using the generated routing rules and a local Node server. All three used a simulated GitHub repository. These local checks don’t cover a deployment on the providers’ servers.

With 0.10.0 we also deployed a plain HTML site to Netlify and to Cloudflare Pages, using the files setup writes and a real GitHub repository. On each we created the owner with the setup code, published a heading as one commit with one changed line, saw it on the live address after the next deploy and undid it from History. We started each deploy from the command line. We haven’t tested a site that the host rebuilds from its repository by itself, or a site built from source. Vercel still has the local check only.

The real deployments ran on different versions. Docker and the Next.js route last ran on 0.8.3, each with a published change and an undo. The site with its own Node server ran on December 15, 2026, with an early version: a heading published as a one line commit and undone from History. We haven’t repeated the publish and undo there since. Netlify and Cloudflare Pages ran on 0.10.0.

The [install guide](install.md) has the steps for each host.

## Your computer

The table shows what we ran on the published release, using our [sample sites](https://github.com/crashlattice57/pagemancer/blob/main/fixtures/README.md). Each result opens the run on GitHub, which shows the full log when you’re signed in. Tests on earlier versions are under [Frameworks](#frameworks).

<!-- tested -->
| The site is built with | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Plain HTML | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880479) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880217) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880439) |
| Next.js (App Router) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880479) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880217) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880439) |
| Astro | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880479) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880217) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880439) |
| SvelteKit | [Added and built](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189879983) | [Text edit only](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880277) | [Text edit only](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880349) |
| Vite with React | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880479) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880217) | [Published and undone](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880439) |
| Vite with Vue | [Added and built](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189879983) | [Text edit only](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880277) | [Text edit only](https://github.com/crashlattice57/pagemancer/actions/runs/53339945750/job/165189880349) |
| Eleventy | Not run | Not run | Not run |

Version 0.12.3, checked on January 2, 2027.

- **Published and undone:** we ran `npx pagemancer` in the site’s folder, changed a heading in Chrome, published it as one commit with one changed line, and undid it.
- **Added and built:** we added the editor to the site and built the site. Nothing was edited or published.
- **Text edit only:** a test changed the heading in the home page’s file the way the [free browser editor](#free-browser-editor) does, and the rest of the file stayed the same. The installed editor didn’t open the site, and nothing was published.
- **Not run:** no check on this version opened such a site.
<!-- /tested -->

The desktop preview was tested on Linux only. Testing files with Windows line endings on Linux doesn’t test the Windows launcher.

<!-- systems -->
- Linux: supported. It runs on every change.
- macOS: supported. The full check passed there for 0.12.3. It runs once before each release, not on every change.
- Windows: supported. The full check passed there for 0.12.3. “Published and undone” ran there in Command Prompt, with Git for Windows and Node.js 24. The full check runs once before each release, not on every change.

You also need Git and Node.js 20 or newer. The full check runs on Node.js 20, 22 and 24 on Linux. The check behind “Published and undone” also runs on Node.js 20 there.

The account you make stays on your computer. If you forget its password, run `npx pagemancer reset you@example.com` in the site's folder while the editor is open, and open the link it prints. The sign-in screen shows the full command.

## Known limits

- Content that comes from a database or another service can't be changed by clicking. Neither can wording the code builds from scratch. When the code fills a name or a number into a sentence, you can change the words around it, and the filled-in part stays. The editor says what it found when you click something it can't change, and offers **Ask for a change**. Only an owner can change prices and other numbers, and sentences the code puts together outside a plain HTML element.
- A publish also saves other website files that changed in the folder outside the editor, as a separate commit named "Code update". In a project that has never committed its `package-lock.json`, the first publish adds that file this way. Undo takes back your edit and leaves that commit.
- `setup` doesn't recognize a site that deploys to GitHub Pages. It plans a server of your own, which GitHub Pages can't run. Follow [the steps for a host that can't run code](install.md#a-site-on-a-host-that-cannot-run-code) for those sites.
- A real deployment on Vercel has not been run yet. Netlify and Cloudflare Pages were run with one plain HTML site each.
- With a Git `remote`, a publish is pushed only when everything it would send is the editor's own. If the site folder holds a developer's changes or commits that are not on the remote, the publish is saved and waits, and the owner is told it is waiting for a developer. It goes out once the developer has pushed. The setting `"git": { "pushCodeUpdates": true }` pushes such work along with each publish instead. See [settings](settings.md).
- If a developer pushes a change within about three lines of wording that is being published at the same moment, the editor can no longer prove the commit is its own, and the publish waits for a developer's push.
- `editor.structure: false` stops an editor from moving sections on HTML pages. On a site built from code, swapping the words of two sections still counts as two wording changes.

Three rare cases can happen when a developer works with Git in the same folder at the same moment as the editor:

- If the developer starts a rebase while a publish is under way, the answer after publishing can name the developer's commit instead of the editor's.
- If someone presses Undo in the same instant as the developer stages a revert, the undo can include the developer's revert.
- If a publish was waiting to be sent and its commit has already reached the remote another way, the editor stops waiting without calling the deploy hook. Start the deployment yourself if the site doesn't update.

## Getting help

- For a problem or an idea, [open an issue on GitHub](https://github.com/crashlattice57/pagemancer/issues/new/choose). Include what `npx pagemancer version` prints and the message you saw.
- For a security problem, [report it privately](https://github.com/crashlattice57/pagemancer/security/advisories/new). Please don't open a public issue.
