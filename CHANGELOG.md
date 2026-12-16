# Changes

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
