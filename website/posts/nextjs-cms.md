---
title: "Next.js CMS: how to choose by where your content lives"
description: "Payload, Sanity, TinaCMS, Keystatic, Decap, Pages CMS and Pagemancer compared for Next.js, with the real Git diff from a test edit."
date: "2026-12-23"
updated: "2027-01-02"
primary_keyword: "next.js cms"
cover: "/static/nextjs-cms.webp"
cover_alt: "A hand selects a landscape photo in a page layout on a tablet, beside printed layout sheets and a pencil on an oak desk."
---

Next.js has no built-in CMS, so you add one, and the right one depends on where your content belongs. Payload and Sanity fit content that belongs in a database or behind an API. TinaCMS, Keystatic, Decap and Pages CMS fit Markdown or JSON files with a schema. Pagemancer fits a site whose words are already in its components, when a client needs to change them.

This guide is for developers and small studios choosing a CMS for a Next.js site that someone else will edit. We make Pagemancer, so we say below where another tool is the better pick.

## Next.js CMS options compared

Everything about the other tools comes from their own docs, linked in each row and read on December 23, 2026.

| CMS | Where content lives | What you add to the project | What the editor works in |
| --- | --- | --- | --- |
| [Payload](https://payloadcms.com/docs/getting-started/installation) | Your MongoDB, Postgres or SQLite database | Payload packages, a database adapter, a config and files in `/app` | An admin panel generated from your config |
| [Sanity](https://www.sanity.io/docs/content-lake) | Sanity's Content Lake, as JSON documents | A schema, a studio and queries | Sanity Studio, with [click-to-edit previews](https://www.sanity.io/docs/visual-editing/introduction-to-visual-editing) if you set them up |
| [TinaCMS](https://tina.io/docs) | Markdown, MDX and JSON files in Git | Collections in `tina/config.ts` and queries to its GraphQL API | Forms at `/admin`, with [visual editing](https://tina.io/docs/contextual-editing/react) on pages that use its `useTina` hook |
| [Keystatic](https://keystatic.com/docs/installation-next-js) | Files on disk or in GitHub | A schema in `keystatic.config.ts`, admin pages and an API route | Forms at `/keystatic` |
| [Decap CMS](https://decapcms.org/docs/nextjs/) | Files in Git | `index.html` and `config.yml` in `public/admin` | Forms at `/admin/index.html` |
| [Pages CMS](https://pagescms.org/docs/) | Markdown, YAML and JSON files in GitHub | One `.pages.yml` file | Forms in its hosted app, or one you host |
| [Pagemancer](https://pagemancer.com/docs/status/) | The components, data files, JSON, Markdown and MDX you already have | One route file, a settings file, and the Pagemancer package or a copy of it | The page itself |

## Start with where your words are today

Open the repository and look for the text your client will ask to change.

- **In `page.tsx` and other components.** A schema-based tool needs that text moved into content files or a database first. Click-to-edit works on it where it is.
- **In a folder of Markdown or MDX posts with the same fields.** A file-based CMS with a schema fits well. Each field gets its own input, and every new post starts with the right ones.
- **In a database, or shared with a mobile app or a second site.** Use a headless CMS. Files in one repository are the wrong home for that content.
- **Nowhere yet.** You are free to pick the content model first, so compare Payload, Sanity and TinaCMS before you write the pages.

## When a headless CMS for Next.js is the better pick

Choose **Payload** when the site is also an application. Its docs list an admin panel, database migrations, REST and GraphQL APIs, authentication and access control, [all from one config](https://payloadcms.com/docs/getting-started/what-is-payload). It installs into your Next.js app folder. Check its [supported Next.js versions](https://payloadcms.com/docs/getting-started/installation) first, because it doesn't support every 15 and 16 release.

Choose **Sanity** when several front ends read the same content, or when editors need structured documents with references between them. You define the schema, and your pages query the content.

With both, you write the content types and change your pages to fetch from them. That work pays off when you have many entries of the same type. For a five-page marketing site with its text in JSX, it can take longer than the edits it saves.

## When a Git-based CMS fits

TinaCMS, Keystatic, Decap CMS and Pages CMS keep content in files, so an edit shows up in your Git history like any other change.

They suit a Next.js blog, a changelog, or team and case study pages. You describe each type of content once, and the client fills in a form with those fields. TinaCMS adds a GraphQL API and visual editing for React. Pages CMS works from a single config file. Keystatic keeps its schema in TypeScript and can save to your local files while you build.

If your posts share strict fields, pick one of these over Pagemancer. A form with a required date field does that job better than clicking on a page.

## When the words are in your components

Many Next.js marketing sites have a heading in `app/page.tsx`, a tagline in a JSON file and a list of services in a TypeScript array. Pagemancer reads those files, matches them to the rendered page and lets your client click the words.

To see what that does to the code, we ran Pagemancer on a copy of its [sample Next.js site](https://github.com/crashlattice57/pagemancer/blob/main/fixtures/README.md), a small national park guide. We clicked and changed three pieces of text: the home page heading, the tagline and one park summary. Before anything is saved, the editor lists each change with the old and new wording.

![The Review and publish window lists old and new wording for two edits and marks both as shared content.](/static/nextjs-cms-review.webp)

Publishing made one commit under the editor's name. These are the changed lines in `app/page.tsx`, `lib/parks.ts` and `lib/site.json`:

```diff
--- a/app/page.tsx
+++ b/app/page.tsx
-    <h1>Geysers, granite and sandstone</h1>
+    <h1>Geysers, granite and red sandstone</h1>
--- a/lib/parks.ts
+++ b/lib/parks.ts
-    summary: "Old Faithful sends a column of hot water and steam above the Upper Geyser Basin.",
+    summary: "Old Faithful erupts above the Upper Geyser Basin.",
--- a/lib/site.json
+++ b/lib/site.json
-  "tagline": "A field guide to Yellowstone, Yosemite and Zion",
+  "tagline": "A field guide to three national parks",
```

Three files changed by one line each, and the code around them stayed the same. The park summary also appears on the Yellowstone page, so it changed there too. The editor marks text like that as shared before you publish. [Editing shared content](https://pagemancer.com/docs/shared-content/) explains those labels.

### What your client can change

On Next.js, your client can edit text, links, pictures and page names. They can copy, move and remove cards, list items and sections, add a page from a copy, and delete a page. A publish can be taken back from History. If later changes build on it, the editor says so and you change it back by hand.

### What a click can't change

The same sample builds one sentence from two values in `components/ParkFinder.tsx`:

```tsx
<p>{`${park.name} became a national park in ${park.established}.`}</p>
```

When we first ran this, clicking the sentence opened a message that said "This cannot be changed here". Since version 0.12.0, clicking it opens the words the code doesn't fill in, "became a national park in". Change them and all three parks follow, because the three cards share that line. The name and the year stay as the code fills them in.

To let someone write a different sentence for each park, a developer moves the whole sentence into `lib/parks.ts` as its own field and renders `{park.history}`. We did that, and each one opened for editing like the rest.

Content that comes from a database or another service still can't be changed by clicking. The editor says so and offers **Ask for a change**.

## What is tested on Next.js

- Next.js, with one route, was run on a real deployment.
- Netlify and Cloudflare Pages were each run on a real deployment, with a plain HTML site.
- A static site on Vercel was run against a local stand-in only.
- Linux, macOS and Windows are supported. On Windows, install Git for Windows first.

The route needs the App Router. To edit a Pages Router preview or a static export, run Pagemancer as a separate server. The [install guide](https://pagemancer.com/docs/install/) covers live sites on a static host. The [status page](https://pagemancer.com/docs/status/) has the current test results and known limits.

Edits are saved to GitHub, or to the folder on disk when the server has one. For GitHub, use a private repository, because sign-ins are kept on a separate branch there. The live site shows the change after your host rebuilds it.

## Best CMS for Next.js by situation

| Your site | Pick |
| --- | --- |
| An app with user accounts, roles and records | Payload |
| Content shared by several sites or apps | Sanity or Payload |
| A Markdown or MDX blog with strict fields | TinaCMS, Keystatic, Decap CMS or Pages CMS |
| Modeled content in Git that you want to query | TinaCMS |
| A finished marketing site with text in components and JSON | Pagemancer |

If part of the site is in Astro, read the same comparison for [Astro CMS options](https://pagemancer.com/blog/astro-cms/).

## Next step

You can try click-to-edit on your own Next.js project before you add anything to it. You need Git and Node.js 20 or newer. Run this in the folder that holds `package.json`:

```sh
npx https://pagemancer.com/get
```

It starts your dev server if it isn't running and opens the editor in your browser. Your files stay as they are until you press Publish. When you want the editor on the live site, the [setup guide](https://pagemancer.com/docs/setup/) shows each file it adds and asks before writing.

## FAQ

### Does Next.js have a built-in CMS?

No. Next.js renders content from files, a database or an API, and you choose the tool that edits it. Payload and Keystatic can both run inside your Next.js app, so the admin deploys with the site.

### What is the best CMS for Next.js?

It depends on where the content belongs. Payload suits applications with a database, Sanity suits content shared across several front ends, and TinaCMS or Keystatic suit Markdown content with a schema. Pagemancer suits a finished site whose words are already in the code.

### Do I need a headless CMS for a Next.js marketing site?

Often you don't. If one site uses the content and it already sits in components, JSON or MDX, a tool that edits those files avoids a migration. A headless CMS is worth the setup when other sites or apps need the same content.

### Is there an open source CMS for Next.js?

Yes, several. Payload, TinaCMS and Decap CMS describe themselves as open source, and Pages CMS and Pagemancer are MIT licensed. Check where each one stores content before you compare features.

### Can a client edit text inside React components?

Yes, with a click-to-edit tool. Pagemancer finds text in Next.js components and changes the source when your client publishes. Sentences built from several values, and content from a database, still need a developer.
