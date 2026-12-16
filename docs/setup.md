# Set up Pagemancer

Start in the folder that contains your site's `package.json` or HTML pages. Install Pagemancer, then run setup.

```sh
npm install https://github.com/crashlattice57/pagemancer/releases/download/v0.6.1/pagemancer-0.6.1.tgz
npx pagemancer setup .
```

The commands below are written as `pagemancer`. Put `npx` in front when it's installed in the project. From a source checkout, build Pagemancer first and use `node /path/to/pagemancer/dist/cli.mjs`.

Setup checks the framework, hosting files, Git repository and existing settings. Confirm where the site runs and where edits should go. Give the site address if you want to check the live preview headers, or press Enter to stay offline. Review the files marked **Create** and **Keep**. The default answer to the last question leaves everything untouched.

Setup never commits, pushes or deploys. It won't replace an existing file. If you already have a custom route or settings that disagree with your choices, review them first.

## Check a site before installing

```sh
pagemancer doctor .
pagemancer doctor . --url https://example.com
pagemancer setup . --mode standalone --dry-run
```

`doctor` and `--dry-run` never write files. Only a site address that you type into the prompt or supply with `--url` makes a network request. The check reads the home page headers without cookies. It stops at a redirect, so use the final site address. A clean home page check doesn't cover pages that have their own rules.

The editor shows a page in a frame on the site's own origin. If the response says `X-Frame-Options: DENY` or `frame-ancestors 'none'`, the browser will block the preview. Review the policy for the pages you want to edit. Keep other origins blocked. Setup leaves the site's headers alone.

Hosting files can be left over from an earlier deployment. Use `--host server`, `--host vercel`, `--host netlify` or `--host cloudflare` to confirm the target. When setup can't tell, it reports the host as unknown.

## Choose how it runs

**Next.js App Router.** Setup adds `site-admin.config.json` and an optional catch-all route below `app/pagemancer` or `src/app/pagemancer`. If Pagemancer is a dependency, the route imports `pagemancer/next`. Otherwise setup copies the bundled adapter and license files into `pagemancer-vendor/`. Include that folder with the route when deploying. Start Next.js and open `/pagemancer`.

**Standalone.** For a local preview of HTML, run `pagemancer serve . --serve-site`. For a framework such as Astro or Vite, start the site as usual, then run the `pagemancer serve . --proxy` command that setup prints. Use the actual dev server address if you changed its port. Open `http://localhost:4700/pagemancer`.

The standalone option also works for a Next.js static export or Pages Router preview. For production on a static host, use the [shell and hub instructions](install.md#a-site-on-a-host-that-cannot-run-code). See the [host guide](install.md) for the other deployment options.

## Verify the deployment

After you deploy the route and create the first owner, check the address an editor will open. For a site that serves its own admin API, run this as the last deployment step.

```sh
pagemancer verify --url https://www.example.com
```

Use the final hostname, including `www` if the site redirects there. The check requests the editor page, its script and stylesheet, and the sign-in settings. It also checks that signed-out visitors get HTTP 401 when they request private site data. A missing route, an unrelated page with HTTP 200, an unfinished setup or an open API fails the check. It doesn't send a password, edit a file or publish anything.

New installations use `/pagemancer`. An earlier install without a `basePath` keeps `/site-admin`. Check it with `--path /site-admin`. To move it, change `basePath` and the route or proxy together, then redirect old bookmarks to the new page. The settings file keeps its name, `site-admin.config.json`.

For a static shell with a separate hub, sign in through the site and open the page list to check the connection. The command checks same-origin installs only. When testing publishing, confirm the edited text appears in a signed-out browser after the host rebuilds, then try Undo in History.

## Choose where edits go

- `--storage local` saves to the project's files on disk. Use a writable Git checkout. For a local Next.js route, run `pagemancer code .` privately from the same checkout and user account as the server. A production server needs a rebuild to show edits to compiled pages.
- `--storage github` saves to GitHub. Use a private repository because sign-ins live on a separate branch there. Confirm the destination with `--repo owner/name --branch preview`. Configure the host to build from the same branch. Give the host the [three environment variables](settings.md#environment-variables) for GitHub storage. The check lists missing names in the current shell and never prints their values.

## Run without prompts

```sh
pagemancer setup . --mode next --host server --storage local --yes
pagemancer doctor . --json
```

With piped input or `--json`, setup defaults to a dry run unless you supply `--yes`. Both commands exit with status 1 for a blocking issue. Doctor also exits with status 1 when a required environment variable is missing. Setup can write the installation files before those values are available on the host.

For a custom installer, use the same planner from Node.js. Give `applySetup` the original plan in the same process. It checks that its target files still match the plan before writing anything.

```js
import { planSetup, applySetup } from 'pagemancer/setup'

const plan = await planSetup('.', { mode: 'next', storage: 'local' })
console.log(plan.files, plan.warnings, plan.blockers)
if (!plan.blockers.length && process.argv.includes('--yes')) {
  console.log(applySetup(plan))
}
```

To undo an installation, remove only the files listed under **Create** for that run. Keep any settings or routes marked **Keep**.
