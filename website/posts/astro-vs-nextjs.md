---
title: "Astro vs Next.js for a client site: who edits after launch"
description: "Astro vs Next.js for client work: which one fits the site, where the words live in each, and four ways a client can change them after you hand it over."
date: "2026-12-29"
updated: "2026-12-31"
primary_keyword: "astro vs next js"
cover: "/static/astro-vs-nextjs.webp"
cover_alt: "One person hands an open laptop showing a simple page layout to another across a wooden desk, beside a printed layout and a pencil."
fit_tables: true
---

Choose Astro when the client site is mostly pages to read, such as a marketing site or a blog. Choose Next.js when it is also an application, with logins, dashboards or a lot of state in the browser. Neither one gives your client a way to change the words after launch, so pick the editing tool before you hand the site over.

This is for developers and small studios who build a site and then pass it to someone who doesn't write code. We make Pagemancer, one of the editing tools below, so we also say when another kind is the better pick.

## Astro vs Next.js: the short answer

Both projects say what they are for. Astro calls itself a framework for [content-driven websites like blogs, marketing, and e-commerce](https://docs.astro.build/en/concepts/why-astro/). Next.js calls itself [a React framework for building full-stack web applications](https://nextjs.org/docs). All the framework facts here come from their own docs, read on December 29, 2026.

**Astro fits** when most pages are text and pictures, with a few interactive parts. You mark those parts, and Astro [loads JavaScript for them only](https://docs.astro.build/en/concepts/islands/). They can be [React components](https://docs.astro.build/en/guides/integrations-guide/react/), so a React team can keep the ones it has.

**Next.js fits** when the site has accounts, a customer portal or screens that share data as people move around. It also fits when the client already has a Next.js app and the marketing pages belong in it.

Many brochure sites would work in either. In that case, look at what happens after launch.

## Where the words live in each framework

A client asks you to change a heading, a team member or a blog post. This is where you would look, and who could make the change with no editing tool added. Next.js here means the App Router, the newer of its two routers.

| The client wants to change | In Astro | In Next.js |
| --- | --- | --- |
| Words on a page | An `.astro` file. A developer. | A `page.tsx` file. A developer. |
| A blog post | A Markdown file. Anyone at home with Markdown and Git. | An MDX file, if you set it up. Anyone at home with MDX and Git. |
| A list of people or prices | A JSON or YAML file. Anyone careful with its format. | A JSON file, the same. A `.ts` file needs a developer. |
| The title Google shows | The `<title>` tag, or a value passed to it. A developer. | The `metadata` export. A developer. |

The rows look alike because the job is alike. The frameworks differ most in how much they decide for you about posts.

### Astro has a built-in home for repeated content

Astro's [content collections](https://docs.astro.build/en/guides/content-collections/) are sets of entries with the same shape, such as posts or products. You define them in `src/content.config.ts` and point a loader at a folder. You can add a schema, and Astro reports an error when a file doesn't match it. That helps after handover, because a post with a missing date stops the build before it reaches the live site.

Collections aren't meant for everything. For one page or a small number of different pages, Astro's guide suggests putting the content [directly in a page such as `src/pages/about.astro`](https://docs.astro.build/en/guides/content-collections/#when-not-to-create-a-collection). So most client sites end up with both: posts in a collection, and the home page wording in the template.

### Next.js leaves the content setup to you

In the App Router, a page is [a React component in the `app` folder](https://nextjs.org/docs/app/getting-started/layouts-and-pages), and its words often sit right in the JSX. For Markdown and MDX there is [an official package, `@next/mdx`](https://nextjs.org/docs/app/guides/mdx). It doesn't read front matter by default, and the guide suggests using Node's `fs` module or a package such as `globby` to list a folder of posts.

You can build the same structure Astro gives you. You also have to explain it to whoever takes over.

## Test your own site before you choose a tool

Write down five things the client is likely to change in the first year. Then search the project for each one:

```sh
git grep -n "Old Faithful sends"
```

We ran that on two versions of the same national park guide, one in Astro and one in Next.js. The sentence was in `src/data/parks.json` in the first and `lib/parks.ts` in the second. The main heading was in `src/pages/index.astro` and `app/page.tsx`.

Sort your five results into three groups:

- **In a template, a component or another code file, such as `.ts`.** The client needs a developer, or a tool that can edit code files safely.
- **In a Markdown, JSON or YAML file.** Many file-based editors can work with these. Check that yours supports the format.
- **Not found.** Try a shorter phrase first, because bold text, links and line breaks split a sentence. If it's still missing, the words probably come from another service or from code that joins several values. Find out which before you promise the client they can change it.

## Four ways to let a client edit

All four work with both frameworks. The right one depends on your search results more than on the framework.

### The developer makes the changes

You keep the site as it is, and the client sends you a message. This is the right choice when changes are rare, or when wording needs a legal or brand check anyway. Agree on how fast you'll reply and what it costs before launch.

### A headless CMS

The content moves to a database or a separate service with its own dashboard, and your site reads it from there. Choose this when an app or a second site needs the same content, or when several people write, review and schedule posts. You model the content and change your pages to read it.

Ask how a published change reaches the live page. By default, Astro [builds pages ahead of time](https://docs.astro.build/en/guides/on-demand-rendering/), so the site needs a rebuild unless the page is rendered on demand and fetches the content on each request. [Live collections](https://docs.astro.build/en/guides/content-collections/#types-of-collections) are one way to do that. Next.js can [update static content without rebuilding the whole site](https://nextjs.org/docs/app/guides/incremental-static-regeneration), but not when you use [a static export](https://nextjs.org/docs/app/guides/static-exports).

### A git-based CMS

The content stays in files in your repository. You describe the fields once, and the client fills in a form. The change is saved to Git. Choose this for a blog, a changelog or anything with many entries and strict fields. Astro collections suit it well because the files already share a shape. In Next.js, set up the content folder first. Words inside a template have to move into a content file before a form can reach them.

### A click-to-edit tool

The client opens the real page, clicks the words and types. The change goes to the file those words came from, templates included. Choose this for a finished site whose text is spread across pages, components and data files. It is a poor fit for content that lives in a database, or when every entry must pass through fixed fields.

We compare named tools for each framework in [the Astro CMS guide](https://pagemancer.com/blog/astro-cms/) and [the Next.js CMS guide](https://pagemancer.com/blog/nextjs-cms/).

## The same three edits in Astro and Next.js

On December 29, 2026 we opened both versions of the park guide in Pagemancer. They ran Astro 7.5.1 and Next.js 16.5.1. In each one we changed the main heading, a park summary and a line of the trip checklist by clicking on the page.

![A park page open in the editor. The Yellowstone summary is selected, and a small panel holds the new wording with a note that other pages may use it too.](/static/astro-vs-nextjs-edit.webp)

These are the changed lines in Astro:

```diff
--- a/src/pages/index.astro
-  <h1>Geysers, granite and sandstone</h1>
+  <h1>Geysers, granite and red sandstone</h1>
--- a/src/data/parks.json
-    "summary": "Old Faithful sends a column of hot water and steam above the Upper Geyser Basin.",
+    "summary": "Old Faithful erupts above the Upper Geyser Basin.",
--- a/src/pages/visit.md
-- Save a map before you leave home.
+- Save a map to your phone before you leave home.
```

And in Next.js:

```diff
--- a/app/page.tsx
-    <h1>Geysers, granite and sandstone</h1>
+    <h1>Geysers, granite and red sandstone</h1>
--- a/lib/parks.ts
-    summary: "Old Faithful sends a column of hot water and steam above the Upper Geyser Basin.",
+    summary: "Old Faithful erupts above the Upper Geyser Basin.",
--- a/app/visit/page.tsx
-const tip = `Save a map before you leave home.`;
+const tip = `Save a map to your phone before you leave home.`;
```

The person editing did the same thing both times. Each publish was one commit with one changed line, and both sites still built afterward.

We also clicked a sentence the editor can't change in either version: "Yellowstone became a national park in 1872." The code joins the park's name and year, so there is no single line to change. The editor offered **Ask for a change** instead. If your client will want to edit a sentence like that, write it out in full in the data file.

The [status page](https://pagemancer.com/docs/status/) lists what is tested. Next.js with the editor's route has run on a real deployment. So have Netlify and Cloudflare Pages, each with a plain HTML site. A static site on Vercel has only been run against a local stand-in. If your Astro posts don't show up in the page list, [how pages are found](https://pagemancer.com/docs/discovery/) explains the folder names it looks for.

## Next step

Try it on a site you already have, in either framework. You need Git and Node.js 20 or newer. Run this in the folder that holds `package.json`:

```sh
npx pagemancer
```

It starts your dev server if it isn't running and opens the editor in your browser. It's free and MIT licensed, and the account you make stays on your computer. Click the five things from your list and see which ones open. When you want your client to use it on the live site, follow [the setup guide](https://pagemancer.com/docs/setup/).

## FAQ

### Is Astro better than Next.js for a small business website?

Astro is often the closer match, because a small business site is mostly pages to read and that is what Astro is built for. Next.js is the better match if the site needs customer logins or will grow into an app. Either can run a simple site, so your team's experience counts too.

### Can a client edit an Astro site without knowing code?

Yes, once you add an editing tool. Astro doesn't include one. A headless or git-based CMS gives the client forms, and a click-to-edit tool lets them change the words on the page.

### Can a client edit a Next.js site without a headless CMS?

Yes. If the words are in Markdown or JSON, a git-based CMS can edit them. If they are in components, a click-to-edit tool can change them where they are. A headless CMS earns its setup time when other sites or apps share the content.

### Should I move a client from Next.js to Astro to make editing easier?

Not for that reason alone. Moving the pages doesn't give the client an editor, and you would still have to choose one. Add an editing tool to the site you have first, then decide on a move for other reasons.
