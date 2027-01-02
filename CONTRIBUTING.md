# Contributing to Pagemancer

Use Git and Node.js 22.18 or later on the 22 line, or Node.js 24.11 or later. The browser bundle, server integrations and type declarations are built from this checkout.

```sh
npm ci
npm run check
```

Use a fresh copy of a [sample site](https://github.com/crashlattice57/pagemancer/blob/main/fixtures/README.md) when trying edits. From the Pagemancer checkout, run `node dist/cli.mjs doctor /path/to/sample` to see what setup will do. Run `node dist/cli.mjs setup /path/to/sample` and review the files before approving. Keep the sample in its own Git repository so its publish history stays separate.

## Where to make a change

- `src/engine` reads source text, matches it to the page and writes the exact change. Keep the surrounding bytes intact.
- `src/server` handles requests, account data, history and publishing. A conflict on any file should leave every file untouched.
- `src/admin` contains the editor. Check narrow screens, keyboard navigation, empty states and loading feedback.
- `src/adapters` connects hosts. Use the [public interfaces](docs/modules.md) for storage, sign-in, framework and routing changes.
- `src/cli` handles setup. Keep the read-only check separate from writing files.

Add a focused test under `test` and run it with `node --import tsx --test test/name.test.ts`. Use the sample sites or a small, self-contained example. Leave private code, real accounts, access keys and customer material out of issues, screenshots and test data. Change the source files and run the build to regenerate the embedded assets.

## Before opening a pull request

Every production build starts an isolated editor on a temporary local port, checks the sign-in page, tests a temporary owner login and closes the server. To check a deployed site too, set `PAGEMANCER_VERIFY_URL` to its final origin. Use `PAGEMANCER_VERIFY_PATH` for a custom route. Leave both unset for an offline build.

Run `npm run release:check`. It builds the project, checks types, runs the tests, packs the npm archive and installs it offline in a temporary project. It checks each public import, its declarations, framework detection and repeat installation. It also runs `npx` against a local address with an older copy already kept, to prove the newest one runs. The optional live GitHub test needs a disposable private repository and both `SITE_ADMIN_TEST_REPO` and `SITE_ADMIN_TEST_TOKEN`. It creates a temporary branch and removes it afterward. The regular suite covers the GitHub provider offline.

`npm run try:local` does what a new person does, with the package a release would ship: it runs `npx pagemancer` on two plain HTML sites, an Astro site, a Next.js site and a Vite with React site, changes a heading in Chrome, publishes, undoes it, presses Ctrl+C, starts again and resets the password. It needs a build and Google Chrome. The compatibility workflow runs it on Linux, macOS and Windows for every change.

`npm run try:safari -- mac` and `npm run try:safari -- iphone` run the editor in Apple's own Safari, on a Mac. Without one, start the Safari workflow by hand from the Actions page, or with `gh workflow run safari.yml`. `npm run try:keyboard` types on the iPhone simulator's own on-screen keyboard. Do that before a release that changes what a click, a tap or a drag does.

For an editor change, try a page in the affected sample. Edit, inspect the diff, publish, reopen and undo. Include the checks you ran and any limits someone else should know about. For a new framework, include a small sample or route manifest and explain which content can be edited.

## Preparing a release

Check the version in both package files, update the guides and run the release check from a clean checkout. Review `npm pack --dry-run` and the third-party notices inside the archive. Use `npm run pack:release` to make the three files in `release/` and attach all of them to the GitHub release. `pagemancer-npx.tgz` is the one `npx https://pagemancer.com/get` downloads, so that command stops working for a release without it. It holds the same package under a name with the version in it. npm reuses the copy it kept for an address while the package name stays the same, so the new name is what makes it take the new release. The compatibility workflow runs tests only. Before each release, start it by hand on the commit you will release, from the Actions page or with `gh workflow run compatibility.yml --ref main`. That runs the check on macOS and Windows too. Wait for the whole run to pass, then run `npm run systems:write` and push `docs/status.md`. It needs the GitHub CLI, signed in. It reads the logs of that run and writes the table of what ran on each system, with a link behind each result, and the version in the macOS and Windows lines. Add `-- --dry-run` to see the table first. If one fails, fix it before the release. If the result for a system changes, update `README.md` and `website/build.mjs` as well. `npm run systems:check` proves the run, the lines and the links in the table. `pack:release`, `npm:publish` and `npm:check` ask the same and stop with "MACOS IS NOT CHECKED" when one is missing.

Every GitHub release goes to npm too, as the last step. Run `npm run npm:publish` with `PAGEMANCER_NPM_TOKEN` in the environment. It takes `pagemancer-<version>.tgz` from the newest GitHub release, uploads it, and waits until registry.npmjs.org shows that version with the same file. npm can take several minutes to show it, so never publish a version twice. `npm run npm:check` compares the two without a token. A release is finished only when it prints "npm and GitHub both have <version>, the same file." If it prints "NPM IS NOT IN STEP", the release report says so in those words with the reason. Trying a release never needs npm: use `npx https://pagemancer.com/get`.

## Check the host functions offline

The GitHub tests run all three generated functions with simulated storage. To exercise the Netlify and Cloudflare routers too, set `PAGEMANCER_TEST_NETLIFY` and `PAGEMANCER_TEST_CLOUDFLARE` to the absolute paths of installed Netlify and Wrangler executables. Run `node --import tsx --test --test-name-pattern="generated install" test/github.test.ts` after building. Use an isolated environment with only loopback enabled, no credentials and port 4789 free. Netlify uses regular functions. Vercel uses a local Node server with the generated rewrites. Its CLI requires a login.

## Try the desktop preview

With the current build and zip installed, run `node scripts/pack-desktop.mjs`. Extract `release/pagemancer-desktop-preview.zip` outside your project and open Start here.txt. The unsigned launchers open a local folder picker. The package includes a copy of Three Parks for practice. It requires Node.js 20 or newer and Git. The Linux folder picker uses Tk.
