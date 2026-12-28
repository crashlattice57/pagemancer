# Reporting a security issue

Please [report it privately on GitHub](https://github.com/crashlattice57/pagemancer/security/advisories/new). Don't open a public issue. Include the affected version, hosting setup and the smallest example that reproduces the problem. Remove passwords, personal data, tokens, private URLs and session cookies.

Use a disposable site for testing. Keep sign-in data outside the published files. GitHub storage uses a private repository and a separate branch for sign-ins. Give each site its own session secret and limit its GitHub token to that repository.

## What the roles protect

An **owner** can change anything the editor shows. An **editor** can change wording and pictures and, when allowed, copy or move parts and add pages. The server compares every file an editor publishes with the saved one. It turns away changes outside the wording, links that run code, new scripts, embeds and forms, and changes to the address of a script or form.

Some limits to know about:

- Editors can read the source files that hold the site's wording. Keep passwords and keys in environment variables and out of those files.
- Text in code can do more than appear on a page. Pagemancer leaves out setup files, API routes and text given to calls such as `fetch` and `exec`, but it can't know every way a site uses its text. Give the editor role to people you trust.
- The editor runs on the site's own address, so a script on the site can reach a signed-in editor. Only add scripts you trust.
- `npx pagemancer`, `npx pagemancer serve` and `npx pagemancer hub` listen on this computer only. `--host` with any other address serves the sign-in page to that network over plain HTTP, so others on it could read a password when someone signs in. For anything but a quick test, put a web server with HTTPS in front.

## Settings that matter

- `SITE_ADMIN_SECRET` signs every session. Use at least 32 random characters. Anything shorter than 16 is refused.
- Limit the GitHub token to one repository, with read and write access to Contents and nothing else.
- Keep the repository private. Its sign-in branch holds names, emails and scrypt password hashes. Pagemancer refuses to start that branch in a public repository.
