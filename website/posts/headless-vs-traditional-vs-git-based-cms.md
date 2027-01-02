---
title: "Headless vs traditional vs git-based CMS on one small site"
description: "Headless CMS vs traditional CMS for a five to twenty page site, plus the git-based option: where the words live, who can edit and what you maintain."
date: "2026-12-31"
updated: "2027-01-02"
primary_keyword: "headless cms vs traditional cms"
cover: "/static/headless-vs-traditional-vs-git-based-cms.webp"
cover_alt: "A closed wooden box, two small boxes joined by a cord, and an open tray of blank cards that a hand is reaching into."
fit_tables: true
---

A traditional CMS keeps the content and the pages in one system. A headless CMS keeps the content in a separate service and sends it to your site through an API. A small site built with code has a third choice, a git-based CMS, which leaves the words in the site's own repository.

This guide is for developers and small studios choosing how a five to twenty page site gets edited after launch. We make Pagemancer, a git-based tool. We also say when one of the other two is the better pick.

## Headless CMS vs traditional CMS: where the words live

Most comparisons stop at two kinds. Here are all three side by side.

| | Traditional | Headless | Git-based |
| --- | --- | --- | --- |
| Words live in | The CMS database | A content service | Your repository |
| Page comes from | A theme | A site you build | A site you build |
| Client edits in | The CMS admin | The CMS admin | An editor for your files |
| An edit is saved to | The database | The content service | A Git commit |

Say you've built a small park guide and the owner wants to change one heading. The next three sections follow that request through each kind.

## A traditional CMS does everything, so you maintain everything

The owner signs in, opens the page, changes the heading and presses a button. No developer is needed, and the new heading is on the page once any cache clears.

WordPress is the example most people know. Its [database holds every post](https://developer.wordpress.org/advanced-administration/security/backup/), a [theme controls how the pages look](https://wordpress.org/documentation/article/work-with-themes/), and [user roles](https://developer.wordpress.org/plugins/users/roles-and-capabilities/) such as Editor and Author decide who can change what. (We read the documentation linked in this guide on December 31, 2026.)

On a small site, you look after:

- A host that runs [PHP and a MariaDB or MySQL database](https://wordpress.org/about/requirements/)
- The CMS itself, the theme and each plugin, all of which get updates
- Backups of both the database and the files

WordPress tells you to [have a current backup before you update plugins](https://wordpress.org/documentation/article/manage-plugins/), because problems can happen during an update. A managed host may do some of this for you. Ask which parts.

If the site is already built in Astro or Next.js, a traditional CMS also means rebuilding the design as a theme.

## A headless CMS splits the job, and you build the other half

The owner signs in to the CMS and changes the heading in a field. Your site asks the CMS for that field and puts it on the page.

Contentful, for example, [delivers content as JSON](https://www.contentful.com/developers/docs/concepts/apis/) to websites and apps. The same heading can appear on the site, in a phone app and on a screen in the lobby. That is the reason to go headless.

On a small site, you look after:

- The site, which you still build and host
- The CMS account and its access tokens, or your own copy of the CMS
- The content model, meaning the fields the owner fills in
- The code that fetches each field
- For a static site, a way to rebuild it when the content changes

[Astro's guide to Contentful](https://docs.astro.build/en/guides/cms/contentful/) shows most of that list, including the webhook that starts a new build. If you host the CMS yourself, add a server. [Strapi needs Node.js and a supported database](https://docs.strapi.io/cms/installation/cli).

Editing doesn't have to mean filling in forms with no view of the page. Sanity has [visual editing](https://www.sanity.io/docs/visual-editing/introduction-to-visual-editing), where a click on the preview opens the right field. You add that to the site too.

## A git-based CMS leaves the words with the code

The owner opens an editor and changes the heading. The tool writes the new words into a file in your repository and makes a commit. Your host then builds the site the way it does when you push code.

Decap CMS describes this as [editing content stored in your Git repository, alongside your code](https://decapcms.org/blog/git-based-cms-definition-features-best-practices/).

On a small site, you look after:

- The site and its repository, which you already have
- The editing tool, and how people sign in to it

There's no content database to back up, and every full clone holds the words and their history. The awkward parts are real, though:

- Publishing usually waits for a build. Pages CMS says a save [goes live when the build finishes](https://pagescms.org/docs/how-it-works/#publishing).
- Form-based tools edit content files. A heading typed into a template has to move into a content file before a form can show it.
- One repository is a poor home for content that several products share. Decap's own guide [advises against it](https://decapcms.org/blog/git-based-cms-definition-features-best-practices/) when a website and a mobile app need the same content.
- Large images and videos make a repository heavy.

## Which one fits your small site

**Choose traditional** when the client wants to pick themes, add plugins and build new pages without you. It also fits when they already know WordPress, or when the next person to look after the site will.

Contentful sells a headless CMS, and [its own comparison](https://www.contentful.com/blog/headless-cms-benefits-versus-traditional-cms/) says a small business with a few basic information pages may find a traditional one is enough.

**Choose headless** when a mobile app, a second site or a screen needs the same content. It also fits when several people write, translate and approve content every week. For one ten page website, you'd build and maintain that connection to feed a single site.

**Choose git-based** when you've built the site with code, the client mostly changes words and pictures, and you want those changes in the same history as your own.

**Choose none of them** when the site changes twice a year. Make the edit yourself, and agree on how fast you'll do it.

## What one git-based edit looks like in the repository

Here is an example from the Astro version of our sample park guide. The owner clicks a heading on the home page and types a new one.

![The sample park guide open in the editor. The heading under the picture is selected and a small panel holds its new wording, marked This page only.](/static/headless-vs-traditional-vs-git-based-cms-edit.webp)

The heading sits in `src/pages/index.astro`, and one line of that file changes:

```diff
--- a/src/pages/index.astro
+++ b/src/pages/index.astro
-  <h2>Where would you start?</h2>
+  <h2>Which park will you see first?</h2>
```

There was no content file to set up first. Pagemancer found the words in the template. The commit carries the name of the person who published it, so `git log` and `git blame` work as usual.

If other site files changed in that folder outside the editor, they're saved first in a separate commit named "Code update". When several pages may share the words you changed, the editor asks you to confirm before you publish. [Shared content](https://pagemancer.com/docs/shared-content/) explains how it works that out.

## Three questions to ask before you pick a git-based tool

### Does the client need a Git account?

Sometimes. With [Decap's GitHub backend](https://decapcms.org/docs/github-backend/), every user needs push access to the repository. [Pages CMS](https://pagescms.org/docs/how-it-works/) lets you invite people by email, with no GitHub account. In Pagemancer the client signs in on your site with an email and password.

### Do you have to describe the content first?

With Decap you [list your collections in `config.yml`](https://decapcms.org/docs/configuration-options/), and with Pages CMS you [describe the editable files in `.pages.yml`](https://pagescms.org/docs/how-it-works/#branches-and-configuration). You get forms with fixed fields, which suit a blog or a product list. Pagemancer reads the source files and matches them to the page, so there's nothing to describe. Choose a form tool if every entry must have the same fields.

### What does the commit change?

Try one edit in a copy of your site, then run `git show`. You want to see the words you changed and nothing else. If the tool reformats the whole file, your next merge gets harder.

## What Pagemancer can't edit yet

It can't change content that comes from a database or another service. In a sentence your code fills a name or a number into, it changes the words around that part. The editor says what it found when you click something it can't change, and offers **Ask for a change**. New layouts, fonts and colors stay with you.

Plain HTML, Next.js, Astro, SvelteKit, Vite with React or Vue, and Eleventy have each been edited and published on a sample site. In Eleventy, words in Nunjucks or Liquid templates can't be changed yet. Nuxt, Remix and Gatsby are covered by automated tests only. Netlify and Cloudflare Pages have each been run on a real deployment, with a plain HTML site and not one built from source. A static site on Vercel has only been run against a local stand-in. The [status page](https://pagemancer.com/docs/status/) has the full list.

## Next step

If git-based sounds right, try it on a site you already have. You need Git and Node.js 20 or newer. Windows also needs Git for Windows. Run this in the folder that holds `package.json` or your HTML pages:

```sh
npx pagemancer
```

It opens the editor on your computer. Change one heading, publish it and read the commit. Visitors won't see it until you push or deploy.

[Pagemancer](https://pagemancer.com/) is free and MIT licensed. When you want your client to edit the live site, follow [the setup guide](https://pagemancer.com/docs/setup/). If you're still choosing a framework, [Astro vs Next.js for a client site](https://pagemancer.com/blog/astro-vs-nextjs/) covers what changes for the person editing. [The Astro CMS guide](https://pagemancer.com/blog/astro-cms/) compares named tools.

## FAQ

### What are the disadvantages of a headless CMS?

You have to build and maintain the site that shows the content, plus the connection between the two. A static site also needs a rebuild when the content changes. That work pays off when several sites or apps share the content, and rarely does for one small site.

### Is Drupal a headless CMS?

Not by default. Drupal shows its own pages, but its core includes a [JSON:API module](https://www.drupal.org/docs/core-modules-and-themes/core-modules/jsonapi-module/api-overview) that lets another site or app read the content. WordPress is similar: it has themes, and its [REST API](https://developer.wordpress.org/rest-api/) can feed a separate front end.

### Is a git-based CMS also headless?

Often, yes. Decap says [git-based and API-first tools are both headless](https://decapcms.org/compare/git-based-vs-headless-vs-traditional-cms/), because neither one renders your site. The useful question is where the content is kept: in an API service or in your own files.

### Does a five page site need a CMS?

No. You can make the changes yourself if they're rare. Add an editing tool when the client wants to change words without waiting for you.

### Can I switch from one kind to another later?

Yes, but plan for work. Moving from a traditional or headless CMS means exporting the content and rebuilding how the pages get it. With a git-based CMS the words are already in your files, so they stay there if you remove the tool.
