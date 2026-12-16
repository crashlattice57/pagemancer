# Changes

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
