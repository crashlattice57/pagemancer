# Set up Pagemancer

If someone sent you an invitation, open that link and choose your password. On the overview, choose **Edit the home page**. Click the words, make your edit, then press **Publish** to review it. Confirm only the changes you want. Open **History** to see what changed or undo an edit.

## Edit a website without installing anything

1. Open the [browser editor](https://pagemancer.com/file/). Choose **Open website folder** or **Open ZIP**. The files stay on your device, even if your browser calls the folder picker an upload.
2. Select a page or search for words anywhere in the site. Select the words you want to change, then choose **Apply edit**. For HTML pages, **Preview page** shows local pictures and basic styles without running scripts. Sites built with a framework show editable content in file order.
3. To replace a picture, open **Pictures**. Choose a PNG, JPEG, GIF or WebP of the same type, up to 8 MB. Check the image description on each page that uses it.
4. Choose **Review & save** to compare changes, revert individual edits or download a ZIP. The edited copy and the original backup are separate downloads. You can reopen either ZIP here. Download your changes before closing the tab.

Keep the original folder. Both downloads omit common private files and development folders, including .env, .git, node_modules and local Pagemancer accounts. When the project includes source pages, the editor also leaves out top-level folders named dist, build, _site, out or .next. A new build can replace changes made directly in those folders. Other files may still contain private information. Check the contents before sharing. Folders and ZIPs can contain up to 2,500 included files and 60 MB after extraction. Editable pages can be up to 1.5 MB each.

Downloading keeps the live site unchanged. To publish a plain HTML site, replace only the edited files at the same paths in your hosting account. For a site built from code, use your usual build and deployment process. If someone else publishes your site, send them the changed files or use a wording sheet.

## Update a plain HTML site with a hosting file manager

If your website already has an **index.html** home page and your host lets you replace individual files, choose **Prepare hosting update** in **Review & save**. Keep your full project ZIP private. If your host replaces the entire website on each upload, use your normal deployment process instead.

1. Download a fresh ZIP of your website from the host. Choose **Check current ZIP**. The editor compares your starting home page and every changed file with that ZIP. If any differ, open the fresh ZIP and reapply your edits. The editor can’t check changes made after the ZIP was created.
2. Download **restore-files.zip** and keep it somewhere private. Check the listed paths, then download **update-files.zip**. Both ZIPs contain only the files you changed.
3. Extract the update on your device. In the hosting file manager, replace just those files in the folder containing index.html. Leave the rest of the website in place. Open the changed pages in a private tab and check them.
4. To undo an update, first check that nobody has changed those files since. Extract the restore ZIP and put the originals back in the same places.

For sites with a build step or server code, download the working copy and use your project’s normal publishing process. The browser editor never asks for your hosting password.

## Edit one page file without installing anything

Open the [file editor](https://pagemancer.com/file/) and choose an HTML, JSX, TSX, Astro, Vue, Svelte, Markdown or MDX file. You can also save the editor as an HTML file and open it offline. It lists text in page markup and Markdown, plus labels such as image descriptions. It skips words stored in scripts, data lists and other files. It doesn’t run the site.

Click a line, change the words and choose **Apply edit**. Open **Review** to check the old and new text. You can revert individual edits, undo or redo. Choose **Download edited page** to save a copy. Keep the original, check the copy in your project and deploy it as usual. Closing the tab clears the edits.

To get help with wording without sending the page code, open **Work with someone else** and download a wording sheet. Review the words before sharing them. The editor can open that sheet in the same tool, make changes and return the updated sheet. Open the original file and choose **Review a returned sheet**. If the original has changed, make a fresh sheet. Downloading a page or a sheet doesn’t publish it.

## Installing it yourself

You need Git and Node.js 20 or newer. On an older Node.js every command stops with "Pagemancer needs Node.js 20 or newer." Work in the folder that contains your site's `package.json` or HTML pages.

## Open the editor on your computer

```sh
npx pagemancer
```

npm may ask to download Pagemancer. It detects your site and opens the editor. If Git already has your name and email, all you need to do is choose a password. Otherwise the editor asks for those details too.

**On 0.9.0 or older, check the page before you edit.** Those versions can open another project if it’s already running at the same address. If the page looks wrong, press Ctrl+C. Start your site, open its local address in a browser and make sure it’s the right one. Then run `npx pagemancer --proxy http://localhost:3000` with your site’s address in place of the example. From 0.10.0 the editor starts your own site. `npx pagemancer version` prints the version you have.

Publish saves a Git commit in this folder. Visitors see your changes after you push or deploy the site. Press Ctrl+C to close the editor. If Pagemancer started your site, it stops that too.


- Add a folder to open another site, such as `../shop`.
- `--proxy http://localhost:3000` uses a site that is already running at that address.
- `--port 4800` picks the port. `--no-open` keeps the browser closed and prints the link. `--host 0.0.0.0` lets other devices on your network open the editor.
- What you type is checked before the site is started, so a mistake in `--port` or `--proxy` is reported at once.
- `npx pagemancer help` lists every command. `npx pagemancer help serve` or `npx pagemancer serve --help` shows the options of one. `npx pagemancer version` prints the release and the build, such as `0.8.1 (2b802a48bf)`. In a terminal it also asks GitHub if a newer release is out, and prints the command that gets it.

The link holds the code for making the first account. Don't share it.

npx can go on using a copy it already has. `npx pagemancer@latest` gets the newest release. If npm can't be reached, `npx https://pagemancer.com/get` downloads the same release from GitHub. With npm 12 that needs one more option: `npx --allow-remote=all https://pagemancer.com/get`.

To open the editor again later, run the same command in the same folder and sign in with the account you made. If you forgot the password, leave the editor running, run `npx pagemancer reset you@example.com` in a second terminal in that folder, with the email you signed up with, and open the link it prints. When the folder has a settings file or the editor uses another port, the command also needs `--url` and the editor's address. The terminal and the sign-in screen show it in full.

If the command stops, it or npm says why:

| It says | What to do |
| --- | --- |
| `"sevre" is not a command or a folder here.` | Check the spelling, or run `npx pagemancer help` |
| `There is no folder named ../shop here.` | Give the path to a folder that exists |
| `No website found in this folder.` | Run it in the folder that holds `package.json` or the HTML pages |
| `This folder holds several projects. Run this inside the one with your website, for example: apps/web` | You are at the top of a workspace. Change into one of the folders it names |
| `The site's own packages are not installed yet.` | Run the install command it names. In a workspace, packages installed in a folder above count |
| `Refusing to fetch "https://pagemancer.com/get"` | npm 12 blocks installs from a web address until you allow them. Run `npx pagemancer@latest`, or `npx --allow-remote=all https://pagemancer.com/get` |
| `bun is not installed.` | Install the package manager the project asks for, or start the site yourself and add `--proxy` |
| `Port 4800 is in use. Choose another with --port.` | Pick a free port |
| `Unknown option --prot. Did you mean --port?` | Fix the option. Every command refuses options it does not have |
| `site-admin.config.json: "basPath" is not a setting.` | Fix the [settings file](settings.md#how-the-file-is-checked) |

A line that starts with `Check` is a warning and the editor still opens. "These pages look like they are made by a build step" means the HTML was found in `public`, `dist`, `build`, `_site` or `out`, or the settings file names one of them as `root`, in a project with a build script or a site generator. Edits made there are replaced by the next build, so point the editor at the source instead, or carry on if you really edit those files by hand.

For a failure the command has no sentence for, it prints "That did not work:" and what the system reported. Set `PAGEMANCER_DEBUG=1` to see the full error.

## Put the editor on your live site

Have the site’s hosting account handy. For GitHub storage, use a private repository and check which branch the host publishes. Test on a preview first.

```sh
npx pagemancer setup
```

To keep Pagemancer as a dependency, install it once and use the short command from then on.

```sh
npm i pagemancer
npx pagemancer setup
```

An installed copy stays at the version you installed. Run `npx pagemancer version` to see if a newer one is out, and `npm i pagemancer@latest` to get it.

Setup checks the framework, hosting files, Git repository and existing settings. Confirm where the site runs and where edits should go. Give the site address if you want to check the live preview headers, or press Enter to stay offline. Review the files marked **Create**, **Change** and **Keep**. The default answer to the last question leaves everything untouched.

When edits go to GitHub, setup and doctor end with a link to GitHub's token form, already filled in. The link shows on every run while `SITE_ADMIN_GITHUB_TOKEN` is not set in your shell, also with `--yes` and when the output goes to a file or a script. After writing files in a terminal, setup also shows a new session secret and setup code to copy into your host. Those two appear once on your screen and are saved nowhere.

On a folder where it finds no site, setup says so and stops before asking anything. Setup never commits, pushes or deploys. Setup can update `vercel.json`. If you use Vercel, [check both routes](install.md#a-static-site-on-vercel) before you deploy. Keep a copy of your existing settings.

## Check a site before installing

```sh
npx pagemancer doctor .
npx pagemancer doctor . --url https://example.com
npx pagemancer setup . --mode standalone --dry-run
```

`doctor` and `--dry-run` never write files. When something is marked **Fix**, the check lists what to fix and no files, because none would be written. Fix those items, then run `doctor` again. Only a site address that you type into the prompt or supply with `--url` makes a network request. The check reads the home page headers without cookies, and then [opens the pages](#see-what-can-be-changed-before-you-hand-over). It stops at a redirect, so use the final site address. A clean home page check doesn't cover pages that have their own rules.

The editor shows a page in a frame on the site's own origin. If the response says `X-Frame-Options: DENY` or `frame-ancestors 'none'`, the browser will block the preview. Review the policy for the pages you want to edit. Keep other origins blocked. Setup leaves the site's headers alone.

Setup reads the host from the files it finds: `vercel.json`, `netlify.toml`, and `wrangler.toml`, `wrangler.jsonc` or `wrangler.json` for Cloudflare. Hosting files can be left over from an earlier deployment. Use `--host server`, `--host vercel`, `--host netlify` or `--host cloudflare` to confirm the target. When setup can't tell, it reports the host as unknown.

## See what can be changed before you hand over

```sh
npx pagemancer doctor . --url http://localhost:3000
```

With `--url`, `doctor` also opens the site's pages and counts the words on each. It prints how many pieces of text can be changed in the editor, and why the rest can't:

```text
Words on your pages    25 of 26 pieces of text can be changed
  /         13 of 13
  /tickets  12 of 13
      “Gates close at sunset”
        These words are in words/extra.json, line 1. Pagemancer isn't set to read that folder.
```

When something is wrong with a whole page, it says that once, with what to do. The usual causes:

| What it says | What to do |
| --- | --- |
| This page and the files are two versions of your site | Bring the files up to date with the site at that address |
| The words are in files Pagemancer isn't set to read | Add the folder to [`sourceDirs`](settings.md) |
| Your site has this page twice | Remove the finished page that was left behind |
| The words aren't in the site's files | They come from a database or another service. Change them there |

It opens 30 pages. Add `--pages` with a number, `all`, or `none` to skip this. The pages are read in the Chrome, Edge, Brave or Chromium that is already on your computer, without your sign-ins. `CHROME_PATH` names another one. Without a browser it reads the HTML the site sends, which leaves out pages that are put together in the browser. The count never changes the exit status. Add `--json` to get every piece of text with its reason, in `pages`.

## Choose how it runs

**Next.js App Router.** Setup adds `site-admin.config.json` and an optional catch-all route below `app/pagemancer` or `src/app/pagemancer`. If Pagemancer is a dependency, the route imports `pagemancer/next`. Otherwise setup copies the bundled adapter and license files into `pagemancer-vendor/`. Include that folder with the route when deploying. Start Next.js and open `/pagemancer`.

**Function.** HTML, Vite, Astro, Gatsby and Eleventy sites on Vercel, Netlify or Cloudflare Pages get a function that answers at `/pagemancer`, with a copy of Pagemancer beside it. Edits are saved to GitHub and your host rebuilds the site. On Cloudflare, also turn on the `nodejs_compat` compatibility flag. Still choosing a CMS? Compare the [kinds of Astro CMS](https://pagemancer.com/blog/astro-cms/) or the [CMS options for React and Vite sites](https://pagemancer.com/blog/react-cms/).

**Standalone.** For any other site, run `npx pagemancer` in the site's folder. On a server, keep `npx pagemancer serve` running beside the site and follow the [host guide](install.md).

The standalone option also works for a Next.js static export or Pages Router preview. For production on a static host, use the [shell and hub instructions](install.md#a-site-on-a-host-that-cannot-run-code). See the [host guide](install.md) for the other deployment options.

## Verify the deployment

After you deploy the route and create the first owner, check the address an editor will open. For a site that serves its own admin API, run this as the last deployment step.

```sh
npx pagemancer verify --url https://www.example.com
```

Use the final hostname, including `www` if the site redirects there. The check requests the editor page, its script and stylesheet, and the sign-in settings. It also checks that signed-out visitors get HTTP 401 when they request private site data. A missing route, an unrelated page with HTTP 200, an unfinished setup or an open API fails the check. It doesn't send a password, edit a file or publish anything.

New installations use `/pagemancer`. An earlier install without a `basePath` keeps `/site-admin`. Check it with `--path /site-admin`. To move it, change `basePath` and the route or proxy together, then redirect old bookmarks to the new page. The settings file keeps its name, `site-admin.config.json`.

For a static shell with a separate hub, sign in through the site and open the page list to check the connection. The command checks same-origin installs only. When testing publishing, confirm the edited text appears in a signed-out browser after the host rebuilds, then try Undo in History.

## Give someone access

1. Open **People** on the deployed site and choose **Invite someone**. Choose **Editor** for a person who changes the wording or pictures.
2. Share the sign-in link privately. It works once and expires after three days. You can make a new one in **People**.
3. Have the editor make a small change on a preview. Check the updated page in a signed-out browser. Go to **History**, choose **See what changed** and **Undo**, then check that the original is back.

## Choose where edits go

- `--storage local` saves to the project's files on disk. Use a writable Git checkout. For a local Next.js route, run `npx pagemancer code .` privately from the same checkout and user account as the server. A production server needs a rebuild to show edits to compiled pages.
- `--storage github` saves to GitHub. Use a private repository because sign-ins live on a separate branch there. Confirm the destination with `--repo owner/name --branch preview`. Configure the host to build from the same branch. Give the host the [three environment variables](settings.md#environment-variables) for GitHub storage. The check lists missing names in the current shell and never prints their values.

## Run without prompts

```sh
npx pagemancer setup . --mode next --host server --storage local --yes
npx pagemancer doctor . --json
```

With piped input or `--json`, setup can't ask its questions, so it writes nothing unless you supply `--yes`. Without `--yes` it prints "Nothing was written, because setup could not ask its questions here." first, shows the plan and exits with status 2. Add `--dry-run` when a review is all you want.

| Exit status | Meaning |
| --- | --- |
| 0 | Done. Setup wrote the files, they were already in place, or the run was a review (`doctor`, `--dry-run`) with nothing to fix |
| 1 | Something has to be fixed first, or the command could not run: an item marked **Fix**, an unknown option, a folder that is not there, a settings file that was refused. Doctor also uses 1 when a required environment variable is missing |
| 2 | Setup had files to write, could not ask and was not given `--yes`. Nothing was written |

Setup names an option it does not know, such as `Unknown option --storge. Did you mean --storage?`. It can write the installation files before the environment variables are available on the host.

For a custom installer, use the same planner from Node.js. Give `applySetup` the original plan in the same process. It checks that its target files still match the plan before writing anything.

```js
import { planSetup, applySetup } from 'pagemancer/setup'

const plan = await planSetup('.', { mode: 'next', storage: 'local' })
console.log(plan.files, plan.warnings, plan.blockers)
if (!plan.blockers.length && process.argv.includes('--yes')) {
  console.log(applySetup(plan))
}
```

To undo an installation, remove only the files listed under **Create** for that run, and the two `/pagemancer` rewrites if `vercel.json` was listed under **Change**. Keep any settings or routes marked **Keep**.
