---
title: "Astro CMS: git-based, headless and click-to-edit compared"
description: "Compare headless, git-based and click-to-edit CMS options for Astro, including what changes in your files and what your client sees."
date: "2026-12-22"
updated: "2027-01-02"
primary_keyword: "astro cms"
cover: "/static/astro-cms.webp"
cover_alt: "A person’s hands use a mouse beside a notebook and USB cable while a large monitor shows a text-free website layout with a selected content block."
---

Astro does not ship with a CMS. You can connect a headless API, add a git-based editor with a content schema, or let your client edit the rendered page with a click-to-edit tool.

This is for developers and small studios that build Astro sites and need clients to change words and pictures.

## Three kinds of CMS for Astro

Choose an Astro CMS based on where content should live, how much structure you need, and how your client wants to edit.

| Kind of tool | Source of truth | What you build | What the client sees |
| --- | --- | --- | --- |
| Headless CMS | Content in another service | API queries, content mapping and page templates | A separate dashboard with fields and entries |
| Git-based CMS | Files in the project | A schema that maps editor fields to those files | Forms for fields such as title, image and body |
| Click-to-edit editor | Files already used by the page | A connection between rendered content and its source | The site itself, with editable words and pictures |

Each approach can handle an Astro blog. The difference is what happens to `src/content/`, `src/pages/` and any remote content when an editor publishes.

If WordPress is also on your list, read [headless vs traditional vs git-based CMS](https://pagemancer.com/blog/headless-vs-traditional-vs-git-based-cms/).

## Headless CMS: content stays outside the Astro project

An Astro headless CMS keeps content in a service that Astro reads through an API. Your Astro files contain the templates and code needed to request, map and render that content.

Before an edit, a title and image may exist only in the remote content record. The matching page under `src/pages/` renders values returned by the API. There may be no Markdown file or front matter for that entry under `src/content/`.

After the client edits and publishes, the remote record changes. The Astro template usually stays the same, and no local front matter needs to change. The site then needs to read the updated content through the connection you built.

The client works in a separate dashboard where they choose an entry, change its fields and publish it.

The tradeoff is that you own the API connection and the mapping between remote fields and Astro components. Local source files do not contain the complete content history.

[Astro's CMS guide list](https://docs.astro.build/en/guides/cms/) (read December 20, 2026) includes headless CMS guides and lists Keystatic. Check it if you are considering Keystatic for Astro or need remote content.

## Git-based CMS: a schema controls file editing

A git-based CMS keeps content in the repository. You define a schema that explains which files can be edited and which fields they contain.

Before an edit, a post under `src/content/blog` can contain front matter for values such as its title and picture, followed by the post body. A route under `src/pages/` reads that content and renders the page.

After an edit, the CMS changes the matching values in the content file. A title field changes the title in front matter. A body field changes the Markdown or MDX body. The page template normally remains unchanged unless the editor is also allowed to manage layout or structure.

The client sees a form rather than the finished page. The schema gives each value a field, such as text, image or longer content. For repeatable content such as posts, team members or park pages, this can limit edits to the fields you define.

You need to maintain the schema when the content model changes. A new front matter value may also require a new field in the editor. A git-based tool is a better pick when strict fields matter more than editing directly on the rendered page.

## Click-to-edit: an Astro visual editor on the page

A click-to-edit tool starts with the rendered Astro page and connects visible content back to the source. The client opens the site, clicks the wording or picture they want to change, and edits it in context.

Before an edit, the source can live in a component, data file, JSON file, Markdown file, MDX file or front matter. A route under `src/pages/` may render one page directly or act as a template for many content entries.

After an edit, the source value changes where it already lives. Editing a post title changes that title in its content file. Editing a picture changes its source value. Editing a page name changes the value used for that page rather than moving the content into a separate service.

The client edits the words and pictures on the rendered page instead of finding their matching fields in a separate form. The editor must be able to trace each rendered value back to a clear source value.

Check how content-folder routes are found in [how Pagemancer finds Astro pages](https://pagemancer.com/docs/discovery/) before choosing this approach.

## What Pagemancer edits in Astro

Pagemancer edits text, links, pictures, page names, front matter and content files in Astro projects.

The same editing support covers content in components, data files, JSON, Markdown and MDX. Cards, list items and sections can be copied, moved and removed. Pages can be added from a copy and deleted.

For an Astro content collection, a post can stay under `src/content/blog`. If the project uses `src/pages/blog/[...slug].astro` or `src/pages/blog/[slug].astro`, Pagemancer lists a page for each Markdown or MDX file when the route folder and content folder share the same name.

Posts appear under Pages without requiring a sitemap. Lowercase file names made from letters, numbers and dashes are listed directly. A post with its own slug is listed under its file name. Open it by its real address.

When the client signs in, they see the pages in the site and can open the page they want. They click supported words, links or pictures on the rendered page. Publishing saves the changes to the project through Git rather than moving the content into a separate database.

Pagemancer is an open source CMS for Astro when you want an MIT-licensed editor and file-based content. A schema-driven tool is a better choice when every change must go through fixed form fields. A headless service is a better choice when the same content must be managed outside the Astro repository.

## Content collections and front matter after each kind of edit

Astro content collections organize related content. Front matter holds structured values at the start of a Markdown or MDX file, while the main content follows it. Astro documents the available collection patterns in its [content collections guide](https://docs.astro.build/en/guides/content-collections/) (read December 20, 2026).

A post at `src/content/blog/zion.md` can look like this:

```md
---
title: "Zion National Park"
---
Zion National Park is in Utah.
```

A title edit in `src/content/blog/zion.md` can produce this change:

```diff
--- a/src/content/blog/zion.md
+++ b/src/content/blog/zion.md
@@
-title: "Zion National Park"
+title: "Visit Zion National Park"
```

A git-based CMS produces this diff when its title field updates the file. A click-to-edit CMS produces the same diff when the clicked heading maps to that front matter value. A headless CMS leaves the local file untouched and changes the remote entry instead.

Each approach handles a changed post title differently:

| CMS approach | What happens to the content entry | What happens to front matter | What happens to the page template |
| --- | --- | --- | --- |
| Headless API | The remote entry changes | Local front matter may not exist or does not change | It keeps rendering the API value |
| Git-based with a schema | The repository file changes | The title field in front matter changes | It keeps reading the content entry |
| Click-to-edit on the page | The traced source file changes | Front matter changes when it holds the clicked title | It normally stays unchanged |

A picture edit follows the same pattern. The headless tool changes a remote field. The git-based tool changes the field defined by its schema. A click-to-edit tool changes the source value connected to the picture on the rendered page.

## Limits and current test status

Click-to-edit depends on a clear path from the rendered page to the source. In Pagemancer, when code fills a name or a number into a sentence, you can change the words around it and the filled-in part stays. Content from a database or another service can't be changed by clicking. The editor says what it found and offers Ask for a change.

Astro has been edited and published on a sample site. Linux is supported and runs on every change. macOS and Windows are supported too, and the full check runs once on both before each release. On Windows, install Git for Windows first.

For hosting, a developer-owned server or Docker has been run on a real deployment. So have Netlify and Cloudflare Pages, each with a plain HTML site: we published a heading, saw it on the live address after the next deploy and undid it from History. On those two hosts we haven't tested a site built from source, such as an Astro project, or one the host rebuilds from its repository by itself. Vercel static hosting has only been run against a local stand-in.

The current details and publishing limits are kept on [the Pagemancer status page](https://pagemancer.com/docs/status/).

## How to choose a CMS for Astro

Choose a headless CMS when content must live outside Git, serve more than one product, or follow a separate editorial system. You will need to build and maintain the API connection.

Choose a git-based CMS when content should remain in the repository and editors need fixed fields. Expect to maintain a schema alongside the content model.

Choose an Astro visual editor when the client wants to edit the page they are looking at and the visible content maps back to project files. Pagemancer fits this case when text, links, pictures, page names, front matter and content files should stay in the Astro project.

Decide whether the source of truth belongs in an external service or the repository. Then choose whether your client should edit through forms or directly on the page.

## Next step

To try click-to-edit on an existing Astro project, follow [the Pagemancer setup guide](https://pagemancer.com/docs/setup/). You need Git and Node.js 20 or newer, then run this command in the folder containing the site's `package.json`:

```sh
npx https://pagemancer.com/get
```

The command detects the site, starts its development server when needed and opens the editor. You can stop after checking how the pages and editable content are found.

## FAQ

### Does Astro come with a CMS?

No. Astro can render local files or content from an API, but you choose and connect the editing system. That system can be headless, git-based or click-to-edit.

### What is a good CMS for an Astro blog?

Use a git-based or click-to-edit CMS when posts should stay in `src/content/blog`. Use a headless CMS when posts should live in another service or feed several products.

### Can Pagemancer edit Astro front matter?

Yes. Pagemancer supports front matter and content files in Astro projects. It also edits text, links, pictures and page names when it can trace them to their source.

### Is there an open source Astro CMS?

Yes. Pagemancer is an open source, MIT-licensed option that edits the existing project files. Other open source tools may use schemas or separate editing interfaces, so compare where content lives and what the client sees.

### When is a headless CMS better than a visual editor?

A headless CMS is a better pick when content must be shared across sites or apps, or managed outside the repository. A visual editor is a better fit when the client wants to click the rendered page and change content that already lives in project files.
