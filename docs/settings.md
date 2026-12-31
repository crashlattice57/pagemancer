# Settings

Settings live in `site-admin.config.json` at the top of the project. On a static Vercel site they live inside `api/site-admin.mjs` instead, as the object passed to `vercel(...)`. A hub reads one JSON file per site from its settings folder. Put the site settings alongside `origins` in that file.

| Setting | What it does | If left out |
| --- | --- | --- |
| `siteName` | The name shown in the admin | `Website` |
| `root` | The folder that holds the pages, for HTML sites | The project folder |
| `kind` | `"source"` for a site built from components (Next.js, Vite, Astro and so on) | An HTML site |
| `sourceDirs` | Folders to read text from on a `"source"` site, for example `["app", "components", "content"]` | The usual folders for the framework |
| `pages` | Which files count as pages | `["**/*.html"]` |
| `exclude` | Files that are not pages, such as a shared footer kept in its own file | Nothing |
| `collections` | Groups of pages that grow, such as blog posts: `[{ "name": "Blog posts", "dir": "post" }]` | None |
| `mediaDir` | Where uploads go | `images` |
| `mediaExtraDirs` | Other folders to show under Images and files | None |
| `cleanUrls` | Pages are served without `.html` | `true` |
| `liveUrl` | The public address of the site, used for links and previews | The address the admin is opened on |
| `sitemap` | [Discover additional page addresses](discovery.md) from a sitemap on the site. Set a path or use `false` to turn it off | `/sitemap.xml` on source sites |
| `basePath` | Setup writes `/pagemancer` here for new installs | `/site-admin` for older settings |
| `storage` | Where changes are saved. `{ "type": "local" }` for a folder on disk, with optional `remote` and `branch` to push. `{ "type": "github", "repo": "owner/name", "branch": "main" }` for hosts without a disk | `local` |
| `state` | Where sign-ins are kept. `{ "type": "file" }` on disk, `{ "type": "branch" }` on a branch of the GitHub repository | `branch` with GitHub storage, otherwise `file` |
| `editor` | What people with the editor role may do: `structure` (copy, move and remove sections, cards and list items), `pages` (add pages), `seo`, `media`. Owners can always do everything | All allowed |
| `brand` | Your name, link, logo, accent colour and support email, shown in the admin | None |
| `blockInEditor` | Script addresses that are switched off inside the editor, so editing is not counted as visits | Common analytics tools |
| `webhook` | An address to call after every publish, for hosts that need a nudge to rebuild. A publish that is saved but has not reached the Git remote yet calls it once it has been sent | None |
| `git` | `{ "publishedWith": false }` leaves the line `Published-with: Pagemancer <version>` out of the commits. For one run, start with `--no-published-with` instead. For a site folder with a Git `remote`: `{ "pushCodeUpdates": true }` pushes a developer's own unpushed work in that folder along with the next publish. Left out, such a publish is saved and waits until the developer has pushed | Adds the line. Waits for the developer |
| `allowedOrigins` | Other addresses the admin may be opened from | Only the site's own |

## How the file is checked

Every command that reads the settings checks them first, and so does a site that starts the editor from its own code. A mistake stops the command with exit status 1 and one line that names the file and the setting:

```text
site-admin.config.json: "basPath" is not a setting. Did you mean "basePath"? See docs/settings.md.
site-admin.config.json: "storage.type" must be "local" or "github". See docs/settings.md.
```

- A setting that is not in the table above is refused, also inside `storage`, `state`, `editor`, `brand` and `git`. Before 0.8.1 it was ignored without a word, so a misspelled `basePath` left the editor on the old address. If an older settings file holds a stray entry, remove it or rename it as below.
- A name that starts with `_` or `$` is always allowed. Use `"_note"` for a comment and `"$schema"` for an editor hint.
- Each value has to be of the right kind: text in quotes, `true` or `false`, or a list of text values. `kind` is `"source"` or `"html"`.
- `storage.type` is `"local"` or `"github"`, and `state.type` is `"file"` or `"branch"`. Storage and sign-in stores of your own are [passed in code](modules.md#swap-a-single-part), never named in this file.
- With GitHub storage, `storage.repo` has to look like `owner/name`.
- Each entry in `collections` needs a `name` or a `dir`. A group without a `type` under `storage` means `"local"`, and under `state` it means `"file"`, as before.
- A file that is not valid JSON is named too, with the line to look at when it is known. The contents of the file are never printed.

The files in a hub's settings folder are checked the same way, with the hub settings below allowed as well. The check runs in the `npx pagemancer` commands. A route or function that carries its settings in code is not stopped by it, so run `npx pagemancer doctor` after changing the settings file by hand.

## Hub settings

| Setting | What it does | If left out |
| --- | --- | --- |
| `origins` | Addresses for one site, including the scheme and any port, without a path or trailing slash. The hub adds these to `allowedOrigins` | Required |
| `tokenEnv` | Name of the environment variable with the GitHub token for this site | `SITE_ADMIN_GITHUB_TOKEN` |
| `setupCodeEnv` | Name of the environment variable with this site's first sign-in code | `SITE_ADMIN_SETUP_CODE` |
| `storage.dir` | Absolute path to the Git folder for a site on the same server | Required for local storage on a hub |
| `state.branch` | Private branch for sign-ins when the hub saves to GitHub | `site-admin-state` |

Use a separate repository or local folder for each site. List alternate addresses for the same site together. The hub chooses a site from the request's Origin header. For a GET without that header, supply the full site address in `?site=`. The address selects the site. Private pages still require sign-in.

## Environment variables

| Name | Needed when | What it is |
| --- | --- | --- |
| `SITE_ADMIN_SECRET` | Hosts without a disk | At least 32 random characters. Signs the sessions. Anything shorter than 16 is refused |
| `SITE_ADMIN_SETUP_CODE` | Hosts without a disk | A code you choose for making the first account |
| `SITE_ADMIN_GITHUB_TOKEN` | GitHub storage | A token with read and write access to Contents on the one repository |
| `SITE_ADMIN_DATA_DIR` | Optional, server installs | Where sign-ins are kept on disk. Otherwise a folder under the home directory |

On a server install the secret and the setup code are made for you and kept in the data folder.
