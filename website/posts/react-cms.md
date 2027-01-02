---
title: "CMS for React: which kind fits a Vite marketing site"
description: "Headless, file-based and click-to-edit CMS options for React compared, with the real Git diff from a Vite site whose words are in JSX."
date: "2026-12-24"
updated: "2027-01-02"
primary_keyword: "cms for react"
cover: "/static/react-cms.webp"
cover_alt: "A developer's hand on a mechanical keyboard at a sunlit wooden desk, with blurred lines of code on the monitor and an open folder beside it."
---

The right CMS for React depends on where your words are now. If several sites or apps share the content, use a headless CMS such as Strapi or Sanity. If it belongs in Markdown or JSON files, use a file-based one such as TinaCMS or Decap CMS. If the site is finished and its words are already in the JSX, a click-to-edit tool such as Pagemancer can change them where they are.

This guide is for freelance developers and small studios who built a marketing site with Vite and React and need a client to change words and pictures. We make Pagemancer, so we also say where another tool is the better pick.

## React CMS options compared

React [describes itself as a library](https://react.dev/) that doesn't prescribe how to do data fetching, so every CMS brings its own way to get content onto the page. The facts about other tools come from their own docs, linked below and read on December 24, 2026.

- **Strapi** keeps content in [a SQL database](https://docs.strapi.io/cms/configurations/database) behind your own Strapi server. You add content types and requests to its API. Its [React guide](https://community.strapi.io/integrations/react-cms) uses Vite.
- **Sanity** keeps content in its hosted [Content Lake](https://www.sanity.io/docs/content-lake). You add a schema, a studio, and queries through [its client](https://www.sanity.io/docs/apis-and-sdks/js-client-getting-started), which also runs in the browser.
- **TinaCMS** keeps content in [Markdown, MDX and JSON files](https://tina.io/docs) in Git. You add a schema in `tina/config.ts` and queries to its API.
- **Decap CMS** keeps content in files in [your Git repository](https://decapcms.org/docs/intro/). You add an [admin folder](https://decapcms.org/docs/install-decap-cms/) with `index.html` and `config.yml`, and your own code to read the files.
- **Pagemancer** edits [the components and data files](https://pagemancer.com/docs/status/) you already have. You add one function on your host, or a settings file and a small server.

Two other names come up often in this search. Keystatic has [guides for Astro, Next.js and Remix](https://keystatic.com/docs/quick-start), and React Bricks describes itself as a visual CMS [for Next.js and Astro](https://docs.reactbricks.com/core-concepts/what-is-react-bricks/). Check that your setup is covered before you plan a plain Vite site around either one.

To see what each kind leaves you to look after on a small site, read [headless vs traditional vs git-based CMS](https://pagemancer.com/blog/headless-vs-traditional-vs-git-based-cms/).

## Find out where your words are

Open `src/` and search for a sentence your client will want to change.

- **It's in a component**, such as `<h1>Plan your visit</h1>` in `src/Home.tsx`. A headless or file-based CMS needs you to move that text out first and load it back in. Click-to-edit works on it as it is.
- **It's in a `.ts` array or a JSON file.** Click-to-edit works here too. A file-based CMS can take over JSON once you write a schema for it.
- **It comes from `fetch`.** If the address is another service, edit the words there. A headless CMS is made for this. If it's a JSON file in your own `public/` folder, import it from `src/` instead so a click-to-edit tool can find it.
- **It isn't written yet**, and you expect dozens of posts or products. Pick the content model first, then a headless or file-based CMS that fits it.

## What click-to-edit does to a Vite and React site

On December 24, 2026 we ran Pagemancer on a copy of [our Vite and React sample](https://github.com/crashlattice57/pagemancer/blob/main/fixtures/README.md), a three-page national park guide that uses React Router. Nothing was prepared for the editor. It listed all three pages.

Clicking the main heading opens a text box beside it:

![The home page of a park guide with its heading selected. A small panel holds the new wording, with buttons to move, copy or remove the heading.](/static/react-cms-edit.webp)

We changed the heading, the tagline and one park summary, then moved a list item down. The project files stayed the same until we pressed Publish. That made one Git commit in the editor's name, with these lines:

```diff
--- a/src/Home.tsx
+++ b/src/Home.tsx
-    <h1>Geysers, granite and sandstone</h1>
+    <h1>Geysers, granite and red cliffs</h1>
--- a/src/Visit.tsx
+++ b/src/Visit.tsx
-      <li>Check which park entrances are open.</li>
       <li>Look up the forecast for your trailhead.</li>
+      <li>Check which park entrances are open.</li>
--- a/src/content/site.json
+++ b/src/content/site.json
-  "tagline": "A field guide to Yellowstone, Yosemite and Zion",
+  "tagline": "A field guide to three national parks",
--- a/src/data/parks.ts
+++ b/src/data/parks.ts
-    summary: "The granite face of El Capitan rises above the meadows of Yosemite Valley.",
+    summary: "El Capitan is a granite cliff above Yosemite Valley.",
```

The words were in four different files: two components, a JSON file and a TypeScript array. The person editing never had to know that.

On a live Vite site, the change shows once the site is rebuilt. With the function on Vercel, Netlify or Cloudflare Pages, the edit is saved to GitHub and your host rebuilds. On your own server you set up the rebuild, and the `webhook` setting can start it after each publish.

Copying and adding work on the source too. Copying a park card added a fourth entry to the array in `src/data/parks.ts`. Adding a Contact page from a copy of the Visit page created `src/Contact.tsx` and added its import and `<Route>` to `src/main.tsx`. Undo in History took the card and the page out again in a new commit.

## What your client sees

Your client signs in, opens a page and clicks what they want to change. They can edit text, links and pictures, including the description that screen readers use. They can copy, move and remove cards, list items and sections.

Before publishing, they see the old and new wording of each text change and can hold back or discard anything that isn't ready. If the words are used on other pages, the editor says so and asks them to confirm. If the same words are written in two places, it asks which one they mean.

## What a click can't change in React

One line on the parks page is a special case. It is the same line in `src/Parks.tsx`, drawn once for each park:

```tsx
<p>{`${park.name} became a national park in ${park.established}.`}</p>
```

The code fills two values into that sentence. Clicking it now opens the words between them, "became a national park in". A change there shows on all three parks, and the name and the year stay as the code fills them in. When each park needed its own sentence, we gave each one a `history` sentence in `src/data/parks.ts` and rendered `{park.history}`. After that, each sentence opened for editing by itself.

Three limits to know about:

- **Content from a database or an API.** It isn't in your files, so Pagemancer can't edit it. Use that service's own editor.
- **Text with a link or bold words written in the component.** Each part opens by itself. In our sample, clicking the middle of a paragraph opened only the words between the bold text and the link.
- **Page names.** The sample has one `index.html`, so all its routes share one page name. The editor marks that name as shared content.

## When another CMS is the better pick

Choose **Strapi or Sanity** when a mobile app or a second site needs the same content, or when you have many entries of one type. You model the content and write the requests, and editors get structured fields.

Choose **TinaCMS or Decap CMS** when content should stay in Git and every entry needs the same fields, as in a blog. TinaCMS says its [visual editing](https://tina.io/docs/integration/frameworks) works in React-based frameworks. A form with a required date field suits posts better than clicking on a page.

You can also mix them. Posts can come from a headless CMS while the home page stays in JSX with a click-to-edit tool.

If your project is on another framework, read the same comparison for [Next.js](https://pagemancer.com/blog/nextjs-cms/) or [Astro](https://pagemancer.com/blog/astro-cms/).

## Where it has been tested

Vite with React has been edited and published on the sample site. Running the editor on your own server has been done on a real deployment. Netlify and Cloudflare Pages were each run on a real deployment too, with a plain HTML site: we published a heading, saw it on the live address after the next deploy and undid it from History. On those two hosts we haven't tested a site built from source, such as a Vite project, or one the host rebuilds from its repository by itself. A Vercel static site was run against a local stand-in only.

Linux, macOS and Windows are supported. On Windows, install Git for Windows first. The [status page](https://pagemancer.com/docs/status/) has the current list.

## Next step

Try it on your own project before you add anything to it. You need Git and Node.js 20 or newer. Run this in the folder that holds `package.json`:

```sh
npx https://pagemancer.com/get
```

It recognizes Vite and React, starts the dev server if it isn't running and opens the editor. You choose a password and start clicking. Open the page your client asks about most and see how much of its text can be changed. When you want the editor on the live site, follow the [setup guide](https://pagemancer.com/docs/setup/).

## FAQ

### Does React have a built-in CMS?

No. React renders the interface and leaves the content to you. You can load it from a headless CMS, read it from files, or keep it in your components and use a click-to-edit tool.

### What is the best CMS for a React website?

It depends on where the content belongs. Strapi and Sanity suit content that several sites or apps share. TinaCMS and Decap CMS suit files with fixed fields, and Pagemancer suits a finished site whose words are in the code.

### Can I add a CMS to a React site without a backend?

Yes. With a file-based or click-to-edit tool the words stay in your repository, so the site can stay static with no content API or database. The editor can still need a place to run. Pagemancer runs as a function on your host or as a small server beside the site.

### Is there an open source CMS for React?

Yes. TinaCMS is under the [Apache 2.0 license](https://github.com/tinacms/tinacms), and [Decap CMS](https://github.com/decaporg/decap-cms) and [Pagemancer](https://github.com/crashlattice57/pagemancer) are under the MIT license. Strapi's [Community Edition](https://github.com/strapi/strapi/blob/develop/LICENSE) is MIT too, with some folders under a separate enterprise license.

### Can a client edit text inside JSX?

Yes, when the text is written there as a plain string. Pagemancer finds it and changes that line in the component. Sentences put together from several values need a developer first.
