# Changes

## 0.12.4

- On an iPhone, tapping a field zoomed the whole editor in and left it there, with buttons off the side of the screen. It keeps its size now. You can still zoom with two fingers.
- On a phone, the keyboard opened over the box for changing words and hid **Done** and the other buttons. The box now stands on top of the keyboard.

## 0.12.3

- On an iPhone, the sliders in **Design** moved only when your finger landed right on the white dot. Now you can touch anywhere on the bar and the dot comes to your finger.

## 0.12.2

- On an iPhone, tapping ordinary text or a picture on the page did nothing. Only links and buttons answered. Now every tap opens what you tapped, in the live editor, in the editor for plain HTML sites and when **Design** is open.
- In Safari, the list of pages at the top of the editor could show light words on a light box. It can be read again.
- A screen no longer fades in, because Safari could hold the fade back and show an empty screen.

## 0.12.1

- Times, dates and amounts the site works out, such as "14 lb" or "9:40 PM", are named as that. They were said to be missing from the files.
- A page full of numbers no longer gets the notice that many of its words aren't in the files.
- The line at the bottom of the live editor steps aside when you reach the end of a page, so the last words on it can be clicked.

## 0.12.0

More words open for editing, and the editor says why the rest don't.

- These used to answer "This cannot be changed here", and now open like any other text:
  - a sentence with a link or bold words in it that the site's code splits up, and a heading animated letter by letter
  - a paragraph wrapped over several lines in a Markdown file. Only the lines you change are rewritten
  - a sentence with a name, a number or a year filled in by the code. You change the words around it
  - words the site shows with curly quotes, longer dashes or in capitals
  - prices and counts kept as numbers in a data file, for owners. They take digits only, and open only when the page leaves no doubt which item the number belongs to
  - text bound in a Vue template, and Markdown around a `{{ value }}`
- People with the editor role can change a filled-in sentence or bound text when it stands in a plain HTML element, such as a paragraph, a heading or a button. Numbers, and sentences the code hands to a component or puts together elsewhere, take an owner. An editor who clicks one is told so, and can ask for the change.
- Click words that still can't be changed, and the editor says what it found: the file and the line when they are in the files, or that they aren't there at all. **Ask for a change** opens with that filled in. Owners can also choose **Copy for your coding agent**.
- When something is wrong with a whole page, one notice over the page says so, with what to do. Examples: the files are an older version of the site, the words are in a folder the settings leave out, or the site has the page twice.
- "18 of 24 pieces of text can be changed here" is now a button. It lists the other six, with the reason for each. Press one to go to it on the page.
- Clicking a map, a video, a form from another website, a drawing or a code sample says what it is.
- `npx pagemancer doctor --url http://localhost:3000` opens your pages and prints how much of each can be changed, and why the rest can't. It uses the Chrome, Edge, Brave or Chromium on your computer, and adds no download. Without one it reads the HTML. It opens 30 pages unless you add `--pages` with a number, `all` or `none`. With `--json`, the result is in `pages` and `morePages`.
- Security: in 0.11.0 and older, somebody with the editor role could send a hand-made publish request that put a link that runs code, or HTML, into a Markdown page. The editor's own screens never did this. Such a publish is now refused. Update if people you don't fully trust have the editor role.
- A Vite page made of several sections in the router's list is no longer taken for its last section. On one Bolt project that left words on a page uneditable.

## 0.11.0

Owners can adjust the site's look.

- **Design**, in the top bar of the live editor, opens a strip of dials under the page: colors, fonts, spacing, corner roundness and motion timings. The page follows a dial while you drag it, and stays in view above the strip. Only owners see **Design**, on sites built from components.
- A dial exists for each value the site's stylesheet sets once as a variable on `:root`, or in a Tailwind `@theme` block, and the open page shows. A value written straight into a rule gets none. Neither does a shadow, a color that only shows while something is pointed at, or a font the page doesn't already load. A site with no such values gets a short note that says what to ask its developer for, and `docs/for-coding-agents.md` has the line to paste.
- Tap anything on the page while the strip is open. The strip goes to the dials that change it, marks them, and says what you tapped, for example "Button". Close the strip to click words again.
- Pick a dial whose change is further down the page, and the page moves to where it shows.
- **Hold to see before** shows the page as it is published for as long as you press it, with the mouse, a finger or the space bar. **Reset** puts one dial back.
- A changed dial is an unpublished change like any other. **Review and publish** lists it as, for example, "Brand color" with the old and the new value, and you can leave it out or discard it there. Publishing writes the new value in the form the site already uses, so hex stays hex and rem stays rem, as one changed line in the stylesheet. History shows the same names, and Undo works as it does for wording.
- On a site with a dark set of values, the dials change whichever set the page is showing.
- **Hold still**, in the same bar, pauses a page's animations and smooth scrolling while you work. You can still scroll, click and edit. Everyone who edits has it.
- The Vite with React sample names its colors, heading font, corner radius, spacing and one motion time, so there is a page to try the dials on.

## 0.10.2

No change to the editor. This release corrects the guides and the page npm shows.

- The README and the "What works today" page say only what was run. Text written over several source lines is saved on one line. A publish that later changes build on is changed back by hand. The phone layout was tested at phone width in Chrome, not on a physical phone. Each real deployment names the version it ran on.
- The automated checks also run on Node.js 20, the oldest version the guides name.

## 0.10.1

Fixes found by running the editor on real projects exported from Lovable and Bolt.

- `npx pagemancer` starts a project that has two lock files with the package manager your computer has. A Lovable export has one for Bun and one for npm. Before, the command stopped with "bun is not installed" on a computer without Bun.
- The site's address is read from a Vite settings file written as a function, which is how Lovable writes it. Its sites use port 8080.
- On a Vite site with React Router, **Pages** lists the pages the router names. Before, it also listed a page for each file in `src/pages`, such as `/Index` and `/AboutPage`, and every edit on the home page asked you to confirm a change to shared content.
- In a project with no Git history, such as a ZIP downloaded from Bolt or Lovable, the first commit holds the whole project. Before, it left out the source files you hadn't edited. Build folders, `.env` files, key files and anything `.gitignore` names stay out.
- When the same words are a heading and a picture's description, the choice calls the second one "Picture description". Before, both had the same name.
- `npx pagemancer` finds your site when another program holds the usual port on one of your computer's two local addresses and your site starts on the other. `--proxy` also takes an address like `http://[::1]:5173`.

## 0.10.0

- `npx pagemancer` starts your own site when another project already answers at the usual local address. Before, the editor could open on that other project. The terminal shows the address it started. If the running site is yours, add `--proxy` with its address.
- `npx pagemancer setup` on a Vercel site adds the second route when `vercel.json` already has the first. Before, the sign-in page could open while the rest of the editor failed to load. When `vercel.json` already sends `/pagemancer` somewhere else, or its `rewrites` isn’t a list, setup stops and names the route to review. It leaves the file as it is.
- `npx pagemancer setup` tells you before you start when the site’s own packages aren’t installed, with the install command for your package manager. It also tells you when the project has no `dev` or `start` script.
- On your own computer, the editor says where a publish goes. The window after a publish is titled **Saved on this computer** and says your website hasn’t changed yet. The first screen and the publish window say the same before you press the button. On a live site the wording is the same as before.
- That window has a **History and undo** button. It also shows a change ID with a **Copy change ID** button, for the person who manages your website. It’s the ID of the Git commit.
- After `setup` for a live site, the next steps name two more things: invite an editor under People, and try a small edit and an undo on a preview before you hand the site over.

## 0.9.0

- Every publish and undo adds one line to its commit message, `Published-with: Pagemancer <version>`, after the `Site-Admin: <email>` line. The `Site-Admin` line is the same as before, and History doesn't show either one.

  ```text
  Edit home

  Site-Admin: ada@example.com
  Published-with: Pagemancer 0.9.0
  ```

  - To leave it out, put `"git": { "publishedWith": false }` in `site-admin.config.json`, or add `--no-published-with` to `npx pagemancer` or `npx pagemancer serve`. The commits are then the same as in 0.8.19.
  - If a script of yours reads the last line of the message to get the email, have it look for the `Site-Admin` line, for example with `git log -1 --format='%(trailers:key=Site-Admin,valueonly)'`, or turn the new line off. Until this release `Site-Admin` was the last line.
  - Code that makes its own storage with `createLocalStorage` or `createGitHubStorage` gets the same commits as before. Pass `publishedWith: true` to add the line.
- After your first publish on your own computer, the window has a small link, **Tell us it worked**. It opens a note on GitHub with the Pagemancer version, what the site is built with, your system and the Node.js version filled in. Nothing about your site is in it, the editor sends nothing by itself, and nobody sees the note until you post it.

## 0.8.19

- After your first publish on your own computer, the window also says that hosted Pagemancer is on the way, with a link to get one email when it opens. It is a plain link: the editor still sends nothing from your computer. A site where you have run setup, a live site and people you invited don't see it.

## 0.8.18

- On a Next.js site without an `AGENTS.md`, the first publish makes one commit again. Next.js 16.5 and newer writes that file by itself when the site starts, and the editor saved it in a second commit beside yours. The file now stays in your folder, and you decide whether to add it. An `AGENTS.md` with your own words in it is saved in the history as before.
- `npx pagemancer` is now also tried on a Next.js site and a Vite with React site, on Linux, macOS and Windows, for every change.

## 0.8.17

- The package on npm has more search keywords and a description that names the frameworks it works with: Next.js, Astro, SvelteKit, Vite, Eleventy and plain HTML. The editor itself is the same as 0.8.16.

## 0.8.16

- `npx pagemancer` works on Windows, with Git for Windows. Before, the guides said to use WSL.
- **Undo** keeps the line endings a file had. Git for Windows writes the files it puts back with Windows line endings, so an undo changed the end of every line on your disk.
- On Windows, a publish waits up to two seconds for a file that a virus scanner or another program still holds.
- On Windows, the command for a forgotten password puts the folder in double quotes, which Command Prompt can read. A missing package manager is named, as on Linux and macOS.
- Changing the address in the first moment the editor loads opens that screen. Before, the screen for the earlier address could stay.
- Started with `npx pagemancer`, the help text, the error messages and the next steps after `init` name every command as `npx pagemancer ...`. Before, they said `pagemancer help`, which a terminal can't find after npx.
- The guides do the same.

## 0.8.15

- When the editor runs on your own computer, the sign-in screen now says what to do about a forgotten password: it shows the `pagemancer reset` command for your account, with a **Copy** button. Before, it told you to ask the site owner, which is you.
- Starting the editor in a folder that already has an account prints the same command in the terminal.
- `pagemancer reset` with `--url` and the address of an editor you started on this computer now finds the account you made there, also when the settings file keeps the live site's accounts on GitHub or in another folder.
- On a live site the sign-in screen is the same as before.

## 0.8.14

- After you publish on your computer, the editor now says to run `npx pagemancer setup` to put it on the live site. Before, it gave a web address that npm 12 refuses.
- The commands in the terminal also use `npx pagemancer`, whichever way you started it. `pagemancer version` names `npx pagemancer@latest` or `npm install pagemancer@latest` when a newer release is out.
- `npx https://pagemancer.com/get` works as before.

## 0.8.13

- The first time you start the editor on your computer, it asks only for a password when Git has your name and email. It says who you will publish as, and **Change** lets you use another name and email. Before, you had to look through three fields.
- When Git has no name or email, the editor asks for what is missing and says what it is for.
- The same screen now says that the account stays on your computer and nothing is sent anywhere.

## 0.8.12

- Pagemancer is on npm. `npx pagemancer` starts the editor and `npm i pagemancer` adds it to a project. `npx https://pagemancer.com/get` works as before.
- Started from npm, the commands it prints for the next step use `npx pagemancer`.

## 0.8.11

- On an Eleventy site, **Pages** shows each page's own title, such as "This is my first post.", instead of a name made from its address. The title comes from the front matter, or else from the page's main heading. The editor's page menu, the search on **Pages** and the questions before a delete use the same names.
- On an Eleventy site, clicking words that come from a Nunjucks or Liquid template now says so and names the file, such as `_includes/layouts/base.njk`. Before, the editor said the words were not in the site's files. When more than one file could be the one, it names none.
- On an Eleventy site, clicking a menu link such as About no longer opens the heading of the About page when the link gets its words from that page's settings. It says which file the words are in.

## 0.8.10

- On an Eleventy site, **Pages** now lists every page. Eleventy's own blog starter showed only its home page. It now shows all 13: the home page, About, the archive, the posts, the tags page and each tag.
- The folders come from Eleventy's own settings, so a site with its pages in `src`, `content` or at the top of the project works without extra setup. Addresses set with `permalink` are followed too.
- On an Eleventy site, a new page can start from any Markdown page in the list. A tag page is never mistaken for a post with the same name when someone deletes it.

Version 0.8.9 was skipped.

## 0.8.8

- Opening a post straight from a link or a bookmark, or reloading the editor on it, now edits that post's text without asking, the same as opening it from **Pages**. In 0.8.6 and 0.8.7 the editor still asked "Which one is this?" there.

## 0.8.7

- A page that says the same as the text of a post edits its own words without asking. In 0.8.6 this worked on the posts themselves, and the About page of Astro's blog starter still asked "Which one is this?"
- The text of a post that you click on another page no longer says **This page only**. It says other pages may use it, and the review asks you to confirm.

## 0.8.6

- Clicking the text of a blog post edits that post, also when other posts say the same thing. Before, the editor asked "Which one is this?" and listed every post with those words, as it did for each paragraph of Astro's blog starter. It works for Markdown and MDX posts on Astro, Next.js and SvelteKit. The question stays when the words are twice in one post and nothing around them tells the two apart, or when a menu or footer says the same.
- The text of a post now says **This page only**, and publishing it no longer asks you to confirm a shared change. A title or description still does, because the list of posts shows it too. So does the text of posts that another Astro page shows in full.

## 0.8.5

- `npx https://pagemancer.com/get` now runs the newest release every time. Before, npm kept the first copy you ever ran and went on using it, so someone who tried an older version never got a newer one. Nothing to clear on your side: run the same command again.
- In a terminal, `pagemancer version` also says when a newer release is out and prints the command that gets it. It is the only command that asks, and it sends nothing about your site.
- The setup guide says what to do when npm 12 answers "Refusing to fetch".

## 0.8.4

- On an Astro site, **Pages** now lists the posts a template makes from a content folder, such as the five posts of Astro's blog starter. Before, they could only be opened by typing their address, because a site running on your computer has no sitemap to read them from. From the list a post can be edited, copied into a new post or deleted like any other page.

## 0.8.3

- The review before publishing no longer shows a stray `{` after wording that is followed by a value in braces, as the first heading of a new Next.js or Astro site is.

## 0.8.2

**This version fixes security problems found in a review of 0.8.1. Please update.**

**Check these before you update**

- With a Git `remote`, a publish no longer pushes a developer's own work along with it. If the site folder holds changes or commits of yours that are not on the remote, the publish is saved, the owner is told it is waiting for a developer, and it goes out once you have pushed. Set `"git": { "pushCodeUpdates": true }` in the settings file to keep the old behaviour.
- A publish that 0.8.1 saved and could not send yet is not sent by 0.8.2 on its own. If the admin shows one as waiting when you update, push it from the site folder once.
- A picture that was uploaded or replaced in 0.8.1 and not published yet has to be picked again after the update. The review names it.
- If a commit hook in the site folder rewrites files as they are committed (a formatter, for example), publishes wait for a developer's push, because the editor can no longer prove the commit is its own. Set `git.pushCodeUpdates` to push them anyway.
- A setup code you chose yourself must be at least 12 characters, or the editor will not start. Codes that Pagemancer made are longer already.
- The editor no longer commits or pushes anything when a page of the admin is merely opened. Files changed outside the editor are committed, and a waiting publish is sent, when someone opens a page or History from inside the admin, or publishes.
- A storage of your own that is asked to replace a picture now gets the version being replaced, and an editor's undo needs the new `filesOf(id)` method. See [Extending Pagemancer](docs/modules.md).

**Security**

- A crafted link to the editor could run code as the signed-in person. The editor now opens only addresses on the site itself.
- Someone with the editor role could undo a developer's code commit by forging an entry in History. Undo is now judged by the files Git itself reports for that commit, and History can no longer be forged through a note or a name.
- Someone with the editor role could copy a SvelteKit page together with its server code, or a route with a loader or an action, to a new address. Only an owner can copy such a page now.
- Files that run on the server (`api/`, `functions/`, Netlify and Supabase functions, `*.server.*`, `+server.*`) are never offered as wording.
- `editor.structure: false` and `editor.seo: false` are now enforced on the server. Before, only the buttons were hidden.
- The built-in server no longer follows a shortcut that points outside the site folder.
- The check that a page is live asks only the address in your settings. Before, it could be pointed at another address through a request header.
- Opening the sign-in page over and over can no longer use up a site's GitHub allowance, and guesses at the setup address are limited.
- Sign-ins are refused in a public GitHub repository also when their branch already exists.
- `--host` with an address other than this computer prints a warning, because sign-in is then sent over the network without encryption.

**Saving and publishing**

- A change that the server turned away because the code had moved on is kept and counted as unsaved until it is back in place. Before, closing the tab at the wrong moment lost it without a warning.
- Adding a page no longer throws away wording you had not published yet on the page it was copied into.
- Replacing a picture that a developer changed in the meantime says so. Before, the newer picture was overwritten.
- The editor never ends a rebase a developer started, also when the remote can't be reached at that moment.
- A commit hook that refuses a publish, and a backup of the accounts that can't be written, each say what happened and what to do.

**First run**

- On your own computer the editor says so: "On this computer" in place of "Live", and after publishing, "Saved as a Git commit in this folder. Push or deploy it the way you usually do to put it on your live site." It never calls your deploy hook or checks your live address from there.
- A site with one page no longer asks you to confirm "shared changes" before the first publish.
- Opening a page no longer shows a page called "Blank" for a moment.
- The editor has its own tab icon and no longer logs an error on a site without one.
- Pages that are not saved as UTF-8 are named on the Pages screen. Before, they were missing without a word.
- The Overview no longer scrolls sideways on a phone.

**The project**

- [What works today](docs/status.md) lists how each framework and host was tested, which systems are supported, and the known limits.
- Issue forms, a pull request template and a code of conduct on GitHub. The check can be run on macOS and Windows by hand before a release. It passes on macOS. It does not pass on Windows yet, so use WSL there.

## 0.8.1

**This version makes the editor hold up when something goes wrong, and say what happened and what to do next.** Editing, publishing and undoing work as before when nothing goes wrong.

**Check these before you update**

- A settings file with an unknown or misspelled setting now stops with a message that names it, such as `"basPath" is not a setting. Did you mean "basePath"?`. Before, it was ignored without a word. Remove stray entries, or start their name with `_`. The values are checked too. See [how the file is checked](docs/settings.md#how-the-file-is-checked).
- With local storage and a remote, a publish that is saved but can't be pushed is no longer an error. The owner is told it is waiting and it is sent again by itself. Anything of your own that calls the publish or undo API gets status 200 with a `notSent` field where it got 502. See [docs/modules.md](docs/modules.md#a-change-that-is-saved-but-not-sent).
- `pagemancer setup` run from a script without `--yes` exits with status 2 and says nothing was written. Before, it exited 0.

**Publishing and saving**

- Bringing in a developer's changes can no longer publish a page with Git conflict markers in it. When a developer changed the same lines, the owner's change stays saved, nothing is merged for them, and the editor asks for a developer.
- A merge or rebase that a developer left unfinished in the site's folder is never touched. The editor publishes nothing until it is finished and says why.
- A page that is not saved as UTF-8 is refused with a clear message, for owners too. Before, its first publish damaged it. A page that starts with a byte order mark keeps it.
- A damaged accounts file no longer reopens first-time setup, where the next person could have erased every account. Sign-in stops with a message for the developer, and a copy of the last good file is kept beside it. A save that cannot make that copy changes nothing.
- If Git fails partway through a publish, the files go back to how they were, so publishing again works. A site that is busy with another Git job says so.
- A refused push is tried once more after bringing in the newer commits. If it still can't be sent, it goes out later by itself, also after a restart. Nothing else is ever pushed on its own: opening the admin does not send a developer's unfinished or unpushed work in the site's folder.
- An undo is refused while a developer has changes staged in the repository, so it never commits them along with it. If Git turns the undo away, the files go back to how they were.
- Publishing works on a server that has no Git name and email set, and when the editor runs as a different user from the one who owns the folder.
- GitHub requests give up after 20 seconds and reads are tried twice, also when an answer breaks off partway. An expired access key, a rate limit and an outage each get their own message.
- Undoing the same change twice says "That change is already undone." A failed undo no longer throws away unrelated work in the folder.
- File names with accents read correctly in History.

**The editor**

- A change that could not be saved is kept and tried again by itself, and Publish waits for it. A change that can never be saved says why and offers to throw it away or ask for a change. Being signed out in the middle of work no longer loses the last edit.
- "Edit this page" on a new page works. Before, the button did nothing.
- Throwing away changes asks first, everywhere.
- A page that can't be opened says so and offers "Try again". Before, "Opening the page" stayed forever.
- When the browser can't keep your changes (private mode, storage full), a banner tells you to publish before closing the tab.
- After being signed out, the sign-in page says your unpublished changes are still there.
- When someone else changed or removed a page you were editing, the message names the page and says what you can do.
- The Publish button explains the box that has to be ticked for shared changes. Before, it was greyed out with no reason.
- "Waiting to publish" opens the review. A list of changes that could not be loaded says so and offers "Try again".
- Error messages stay until you close them. Form mistakes show under the form.
- On a phone, sites built from components get the right tabs.
- Dialogs keep the keyboard inside them and give it back when they close. Field labels are tied to their fields for screen readers.
- Making someone an owner asks first. Messages use page names in place of file paths.

**Setup and the command line**

- Ctrl+C while the site is still starting now stops the site too. Before, its dev server was left running. A server that does not stop when asked is ended after three seconds.
- Node.js 20 or newer is enough to run Pagemancer, and an older one is named at once. Building Pagemancer itself still needs a newer Node.js.
- A mistyped command gets one line in place of the whole help text. `pagemancer help serve` and `pagemancer serve --help` show one command. Help now lists every command and option.
- Every command refuses a folder that is not there or holds no site, and an option it does not have, naming the closest real one. `init` writes nothing for a folder it does not recognise. `invite` and `reset` refuse an address without an `@`.
- A busy port, a missing package manager and a broken settings file each get a plain sentence. `--port` is checked before the site is started.
- At the top of a workspace the command names the folders that hold a site. Packages installed at the top count for a site inside it.
- Pages found in `dist`, `public`, `build`, `_site` or `out` of a project with a build step get a warning that the next build replaces edits made there.
- Setup stops before its first question on a folder without a site. With something to fix, the check no longer lists files to create.
- The link to GitHub's token form shows on every run that still needs the token, also with `--yes`.
- `wrangler.json` is recognised as Cloudflare. `pagemancer version` prints the release number with the build, such as `0.8.1 (2b802a48bf)`.

## 0.8.0

**This version fixes security problems. Please update.**

- Wrong passwords now lock a sign-in. Every earlier version lost the count after each miss, so passwords could be guessed without limit. Tries from many addresses and guesses at the setup code are limited too.
- The check that keeps editors to wording is stricter. A signed-in editor could get code past the old one in source files, HTML pages and SVG uploads.
- Pagemancer won't start keeping sign-ins in a public GitHub repository.
- A session secret shorter than 16 characters is refused. Set a longer one before updating if yours is short. Everyone has to sign in again after it changes.
- Two people can't use the same invite link at the same moment. Links on disk can't lead outside the site folder. Large requests are stopped before sign-in.

**Setup**

- One command opens the editor for the site in a folder. It starts the site, fills in the setup code and adds no files.
- `pagemancer setup` puts the editor on Vercel, Netlify and Cloudflare Pages for HTML, Vite, Astro, Gatsby and Eleventy sites. It fills in GitHub's token form and makes the secret and setup code.
- One download address always has the newest version.

## 0.7.0

- On sites built from components, copy, move or remove any card, list item or section by clicking it.
- Start a new page from an existing one. It stays a private draft until you publish it.
- Delete a page, and bring it back from History.
- Words that appear on several pages are matched to the page being edited, so the editor asks "Which one is this?" less often.

## 0.6.1

- The first publish works on the newest versions of Git.
- Undoing the first edit to a code file that was never added to Git brings the file back. Before, it removed the file.

## 0.6.0

- Arrange sections on the page or in a list.
- Edit words, links, pictures and page names on sites built from components.
