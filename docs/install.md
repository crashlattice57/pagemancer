# Installing

Run the [setup wizard](setup.md) first for a guided install. It can write the Next.js route or set up a standalone server. The steps below also cover manual installation and other hosts. Skip files the wizard already created.

Pick the section that matches where the site is hosted. New installations use `/pagemancer` on the site's own domain. After deploying, [check the sign-in page](setup.md#verify-the-deployment).

For a static host without functions, go straight to [the shell and hub instructions](#a-site-on-a-host-that-cannot-run-code). To try the editor first, run `npx pagemancer` in the project folder. If you forget the password you chose there, run `npx pagemancer reset you@example.com` in the same folder while the editor is open, and open the link it prints.

## A site served from a folder on your own server

Caddy, nginx or Apache serves a folder of files. The admin runs beside it and writes into that folder.

1. Make the site folder a Git repository if it is not one yet (`git init`, then one first commit). History and undo come from Git.
2. In the folder run `npx pagemancer init`. It writes `site-admin.config.json`. In a folder where it finds no site it writes nothing and says so. `--force` writes the settings again when they are already there.
3. Keep the admin running: `npx pagemancer serve /path/to/site`. Use a service manager so it restarts with the server. `--port` and `--host` choose where it listens, `--live-url` gives the site's public address and `--root` the folder with the pages. If the port is taken it stops with "Port 4700 is in use. Choose another with --port."
4. Send `/pagemancer` to it from the web server.

   Caddy:

   ```
   @editor path /pagemancer /pagemancer/*
   reverse_proxy @editor 127.0.0.1:4700
   ```

   nginx:

   ```
   location ~ ^/pagemancer(/|$) { proxy_pass http://127.0.0.1:4700; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }
   ```

5. Stop the web server from handing out the Git folder and the settings file, which now sit in the site folder.

   Caddy:

   ```
   @private path /.git* /site-admin.config.json
   respond @private 404
   ```

   nginx:

   ```
   location ~ ^/(\.git|site-admin\.config\.json) { return 404; }
   ```

6. Open `https://your-site/pagemancer`. Run `npx pagemancer code /path/to/site` to see the setup code, then make the first account.

Keep the lines from step 5 for as long as the `.git` folder sits in the site folder, also if you take the admin off again later. Without them the web server hands the site's history to anyone who asks for `/.git/config`.

A publish writes the file in place, so the change is live at once.

`serve`, `code`, `invite`, `reset`, `init` and `check` all check the folder first. A folder that is not there, or one without a site and without a settings file, stops the command with exit status 1 before anything is written. They also refuse options they do not have and name the closest one. The [settings file is checked](settings.md#how-the-file-is-checked) every time it is read.

### With Docker

```sh
docker build -t site-admin .
docker run -d --restart unless-stopped \
  -p 127.0.0.1:4700:4700 \
  -v /path/to/site:/site \
  -v site-admin-data:/data \
  site-admin
```

`/site` is the folder the web server serves. `/data` keeps the sign-ins. When the web server is a container too, put both on the same Docker network and point the web server at `site-admin:4700`.

A file the admin replaces keeps its owner and permissions, and a new file takes the owner of its folder. The web server, and anyone who copies files in by hand, keep the access they had.

The server needs neither Node nor Git for the setup. Both steps run from the image:

```sh
docker run --rm -v /path/to/site:/site site-admin init /site --url https://your-site
docker run --rm -v /path/to/site:/site --entrypoint git site-admin -C /site init -q -b main
docker run --rm -v /path/to/site:/site --entrypoint git site-admin -C /site add -A
docker run --rm -v /path/to/site:/site --entrypoint git site-admin \
  -C /site -c user.name=Setup -c user.email=setup@your-site commit -q -m "The site as it is today"
```

When the site folder sits inside a volume of the web server's container, mount that part of the volume in place of `-v /path/to/site:/site`:

```sh
--mount type=volume,src=caddy_data,dst=/site,volume-subpath=sites/your-site
```

The setup code is in `docker logs site-admin`, or run `docker exec site-admin node /app/cli.mjs code /site`.

### Keeping a copy on GitHub

Add a remote to the settings and each publish is pushed, as long as the folder holds no work of a developer's that is not on the remote yet (see below). Changes pushed by a developer are pulled in before the next edit:

```json
"storage": { "type": "local", "remote": "origin", "branch": "main" }
```

When a push is refused because the remote has newer commits, the admin brings them in and pushes once more. If the remote can't be reached, the publish is still saved on the server and the editor tells the owner it is waiting. It is sent again the next time someone opens a page or History in the admin, also after a restart, because the server keeps a note of it in the site's Git folder (`pagemancer-unsent`) until the push goes through. The note names the owner's commit, and catching up pushes that commit and nothing after it. So a developer's unfinished or unpushed work in that checkout is not sent because somebody opened the admin, with or without a publish waiting. From 0.8.2 it does not go out with a publish either: when the folder holds changes or commits of yours that are not on the remote, the publish is saved, the owner is told it is waiting for a developer, and it goes out once you have pushed. Set `git.pushCodeUpdates` to `true` in the settings file to push such work along with each publish, as versions before 0.8.2 did. If you rewrite a commit that is waiting, the admin stops trying to send it and logs one line. Push it yourself. If a developer changed the same lines, the owner's change stays saved on the server, nothing is merged for them, and the editor asks for a developer. Bring the two together in the checkout on the server and push. The same goes for uncommitted work of yours elsewhere in the repository that no longer fits after the admin brought in the remote: nothing is pushed, your work stays in `git stash list`, and the files it clashed in need sorting out by hand. Once they are sorted out, the owner's change is sent the next time someone opens a page or History in the admin.

If a developer is in the middle of a merge or rebase in that checkout, the admin leaves it alone and publishes nothing until it is finished. An undo is also refused while a developer has changes staged in that repository, so it never commits them along with it.

## A static site on Vercel

Run `npx pagemancer setup` in the project folder. Choose Vercel if prompted. Setup writes the function in `api/site-admin.mjs`. If your project doesn’t have Pagemancer installed, setup also copies the editor into `api/_site-admin.mjs`.

**On 0.9.0 or older, check both routes in `vercel.json` before you deploy.** Those versions can skip the second route when the first already exists. The sign-in page may open while the rest of the editor fails to load. From 0.10.0, setup adds the missing route, and it stops when the file already sends either address somewhere else. For the default editor address, the `rewrites` list needs both entries.

| Source | Destination |
| --- | --- |
| `/pagemancer` | `/api/site-admin` |
| `/pagemancer/:path*` | `/api/site-admin?__path=:path*` |

Keep your other routes. If either address already serves another page, choose a different editor path before continuing.

1. In the Vercel project settings add three environment variables:
   - `SITE_ADMIN_SECRET`: at least 32 random characters. `npx pagemancer setup` shows a new one you can copy
   - `SITE_ADMIN_SETUP_CODE`: a code you choose, used once to make the first account
   - `SITE_ADMIN_GITHUB_TOKEN`: a GitHub token limited to this one repository with read and write access to Contents
2. Commit and push. Vercel deploys.
3. Open `/pagemancer` on the site and make the first account with the setup code.

A publish is a commit to the branch Vercel deploys, so Vercel rebuilds the site as it does for any commit. We haven't run this on a real Vercel deployment yet. Sign-ins are kept on a separate branch of the same repository (`site-admin-state`), which Vercel does not deploy.

To try it before deploying: `node scripts/try-vercel.mjs path/to/site` with the three variables set in your shell.

## A site with its own Node server

Some sites are served by a small Node server of their own, often inside a container that the host rebuilds from Git on every push. Hand `/pagemancer` to the admin before the server's own routing:

```js
import http from 'node:http';
import { node } from 'pagemancer/node';

const admin = node({
  siteName: 'Three Parks',
  basePath: '/pagemancer',
  root: 'site',
  storage: { type: 'github', repo: 'three-parks/guide', branch: 'main' },
  state: { type: 'branch' },
});

http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/pagemancer' || path.startsWith('/pagemancer/')) return admin(req, res);
  // the rest of your server
}).listen(3000);
```

Without a package install, copy `dist/vercel.mjs` into the project and import `node` from that file instead.

Set the same three environment variables as in the Vercel section. A publish is a commit to the branch the host builds from, so the site rebuilds by itself. Until the new build is up, the editor keeps showing the owner what they just published.

Pass the request before anything has read its body, and before any rule that redirects or rewrites addresses.

## A Next.js site

1. `npx pagemancer init` writes `site-admin.config.json`.
2. Add one file, `app/pagemancer/[[...path]]/route.ts`:

   ```ts
   import { next } from 'pagemancer/next';
   import config from '../../../site-admin.config.json';

   export const { GET, POST, PATCH, DELETE, OPTIONS } = next(config);
   export const dynamic = 'force-dynamic';
   ```

   The package ships its own type declarations, so `next build` type-checks this file with nothing extra to install.

3. On Vercel, Netlify or any host without a disk, use GitHub for saving and add the three environment variables from the Vercel section:

   ```json
   "storage": { "type": "github", "repo": "owner/name", "branch": "main" },
   "state": { "type": "branch" }
   ```

   On a server that has the repository on disk, leave `"storage": { "type": "local" }`.

4. Open `/pagemancer` on the running site.

After a publish the host rebuilds the site. Until it has, the editor keeps showing the new words so the owner can carry on.

Still comparing CMS options for Next.js? Read [how to choose a Next.js CMS by where your content lives](https://pagemancer.com/blog/nextjs-cms/).

## Vite, Astro and other sites with a dev server

For working on the site locally, or on a server that runs the dev or preview server:

```sh
npx pagemancer
```

It starts the site, then the editor, and opens it. To run the two separately, start the site yourself and use `npx pagemancer serve . --proxy http://localhost:5173`, then open `http://localhost:4700/pagemancer`. The admin passes every other address on to the site, so the editor and the site share one address. Give `--proxy` a full address with `http://` or `https://` and no path. If nothing answers there yet, `serve` says so and keeps running, so a server may start the two in either order.

Still choosing a CMS for an Astro site? Read [how the kinds of Astro CMS compare](https://pagemancer.com/blog/astro-cms/).

## A site on a host that cannot run code

On GitHub Pages, S3, shared hosting or a static export from Lovable, the site can serve the admin as three files. A hub on another server handles sign-in and saves edits. One hub can serve several sites. Each site needs its own address at the root of a domain or subdomain.

1. On the hub server, make a private folder for settings. Put one JSON file in it per site. For Three Parks, that file could be `parks.json` with these settings. Use the site's real address and its own private GitHub repository.

   ```json
   {
     "origins": ["https://parks.example.com"],
     "siteName": "Three Parks",
     "basePath": "/pagemancer",
     "storage": { "type": "github", "repo": "three-parks/guide", "branch": "main" },
     "state": { "type": "branch", "branch": "site-admin-state" },
     "tokenEnv": "PARKS_GITHUB_TOKEN",
     "setupCodeEnv": "PARKS_SETUP_CODE"
   }
   ```

   Include each address visitors use, with https and no trailing slash. The hub adds these to `allowedOrigins`. For a site built from source, include `kind`, `sourceDirs` and `mediaDir` from the site's settings. For HTML in a subfolder, set `root`. Keep the sign-in branch private and out of the published site.

2. On the server, set `SITE_ADMIN_SECRET` to long random text. Set `PARKS_GITHUB_TOKEN` to a GitHub token with read and write access to Contents for this repository only. Choose a separate setup code for each site and set `PARKS_SETUP_CODE` for this one. Keep all three values off the public site.

3. Run `npx pagemancer hub /path/to/settings`. It listens on `127.0.0.1:4700` unless you set `--host` or `--port`. Send requests for `https://admin.example.com/pagemancer/*` to that server, keeping the full path. Restart the hub when you change a settings file. Each file is [checked](settings.md#how-the-file-is-checked) when the hub starts. A misspelled or unknown setting stops it with a message that names the file and the setting.

4. In the site project, run the following with your hub's public address.

   ```sh
   npx pagemancer shell . --hub https://admin.example.com/pagemancer
   ```

   This writes `pagemancer/index.html`, `pagemancer/assets/app.js` and `pagemancer/assets/app.css` under the HTML root. For a site built from source it tries `public`, then `static`, then the project folder. Use `--out` to choose the folder that gets published. Commit the three files and publish the site. Make sure the host serves `/pagemancer/` from that folder before any rule that sends all visits to the home page.

5. Open `/pagemancer/` on the site and create the owner account with that site's code. Publishing saves a Git commit. Set the host to publish from that branch. New pictures appear once the host has published them. Run the shell command again when you update Pagemancer or move the hub.

**Trying it on one machine**

For a site on the hub server, you can save straight to the site's Git folder. Set `storage` to `{ "type": "local", "dir": "/srv/three-parks" }` with your own absolute path. Leave out `state` and `tokenEnv`. Set the setup code on the hub. It keeps sign-ins in a separate folder per site under `SITE_ADMIN_DATA_DIR` or `~/.site-admin`.

We tried this with Three Parks served as static files on port 4751 and the hub on port 4752. Chromium created the owner, listed three pages, opened the home page in the editor and published a heading change. Git recorded just that line. We did not deploy to a static host or use live GitHub storage for this check.

## Netlify Functions and Cloudflare Pages

`npx pagemancer setup` writes the files in this section. Both hosts can run the admin on the site's own address. Use the three environment variables from the Vercel section. The examples use Three Parks with HTML at the top of its repository. Change the repository and branch to your own. For a site built from source, add the settings from your project.

**Netlify**

Put this in `netlify/functions/site-admin.mjs`. Set the publish folder to the folder with the built site and the functions folder to `netlify/functions` in `netlify.toml`.

```js
import { web } from './_site-admin.mjs';

export default web({
  siteName: 'Three Parks',
  basePath: '/pagemancer',
  storage: { type: 'github', repo: 'three-parks/guide', branch: 'main' },
});

export const config = { path: ['/pagemancer', '/pagemancer/*'] };
```

Copy `dist/web.mjs` beside it as `_site-admin.mjs`. If the package is installed, you can import `web` from `pagemancer/web` instead.

**Cloudflare Pages**

Copy `dist/web.mjs` to `_site-admin.mjs` at the project root, outside the published files. Turn on `nodejs_compat`. We used the compatibility date `2026-06-01`. In `functions/pagemancer.js` put the following.

```js
import { web } from '../_site-admin.mjs';

const settings = {
  siteName: 'Three Parks',
  basePath: '/pagemancer',
  storage: { type: 'github', repo: 'three-parks/guide', branch: 'main' },
};

export const onRequest = ({ request, env }) => web(settings, env)(request);
```

In `functions/pagemancer/[[path]].js`, add this line so the files and sign-in requests reach the same function.

```js
export { onRequest } from '../pagemancer.js';
```

**What we checked**

We ran Netlify CLI 27.29.0 with `netlify dev --offline` and Wrangler 4.173.1 with `wrangler pages dev site --compatibility-date 2026-06-01 --compatibility-flag nodejs_compat`. In both local runtimes the admin page and JavaScript loaded, the first visit asked for setup, the setup code created an owner, and the signed-in owner could list all three pages. We passed test storage as the third argument to `web(settings, vars, stores)` for these checks. We did not deploy, connect to GitHub or publish through either function in those local runs.

With 0.10.0 we deployed the files setup writes to both hosts, with a plain HTML site and a real GitHub repository. On each, the setup code created the owner, a changed heading was saved as one commit with one changed line, the live address showed it after the next deploy, and **Undo** in History put the file back. We started the deploys from the command line. A site the host rebuilds from its repository by itself wasn’t tested.

## Inviting people

Owners invite people from the People screen: it makes a link the person opens to choose their own password.

From the command line, on a server install:

```sh
npx pagemancer invite name@example.com /path/to/site --url https://your-site
npx pagemancer reset name@example.com /path/to/site --url https://your-site
```

Add `--name "Ada Park"` to an invite to set the name shown in the admin, and `--owner` to give full rights. The email address comes first, then the folder. Anything without an `@` in the first place is refused.

## Checking a site before handing it over

```sh
npx pagemancer check /path/to/site
```

It opens every page the way the editor would and confirms that saving without changes leaves each file byte for byte the same. It exits with status 1 when a page needs a look, when the folder is not there, when the folder holds no site or when the settings file is refused. For a site built from code it has no HTML pages to open, says so and exits with status 0.
