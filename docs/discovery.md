# Finding pages built from a template

A single template can serve hundreds of pages. Pagemancer lists pages it finds in the project files and links first. While you work, it also reads the public sitemap. The extra addresses appear in **Pages** and in the editor’s page menu. The overview count includes them too.

Search by name or address. For example, `zion trails` finds `/parks/zion/trails`. Pages shows 12 results at a time. Choose **Refresh** to check again after a deployment. If an address is missing, use **Open a page by address** and enter its path on this site.

On an Astro site, posts kept in a content folder are listed without a sitemap. A template at `src/pages/blog/[...slug].astro` or `src/pages/blog/[slug].astro` makes one page for each Markdown or MDX file in `src/content/blog`, and Pages shows each of them. This works when the two folders share a name, which is how Astro's own starters are laid out, and for file names written in lowercase letters, numbers and dashes. A post with another kind of name can still be opened by address. A post that sets its own `slug` is listed under its file name, so open that one by its real address.

On an Eleventy site, Pagemancer reads the folders from Eleventy's own settings file and lists the pages made from them. It follows a `permalink` in a page's front matter or in its folder's data file when the address is written out or built from the file's name or a plain title. It never runs the site's code, so an address that code puts together is not worked out from the files. On your computer, those pages come from the finished site in Eleventy's output folder, along with tag pages and later pages of a list. On a live site they come from the sitemap. Posts marked `draft: true` are listed only when Eleventy has built them.

On the page of a post, words that other posts repeat, such as a sign-off, are taken from that post's own file and the editor doesn't ask which one you mean. On any framework it finds the Markdown file by the end of the address: `/blog/spring` is `content/blog/spring.md`, or the post with `slug: spring` in its front matter. When two files fit an address equally well, the editor asks.

Finding an address lets you open the page. Whether you can edit a particular sentence still depends on how the site builds it.

## Sitemap settings

Sites built from source use `/sitemap.xml` by default. To choose another path, add a setting to `site-admin.config.json`.

```json
{
  "sitemap": "/sitemap-index.xml"
}
```

Set `sitemap` to `false` to disable this lookup. Plain HTML sites already list their files and skip it.

The browser requests the sitemap on the site serving the editor. It omits credentials and skips redirects. On a preview, set `liveUrl` to the production site's full origin if the XML contains absolute production links. Pagemancer accepts that exact origin, including the scheme and port, and uses the paths on the preview. This also works for links to child sitemaps. All sitemap requests stay on the preview.

The reader accepts XML sitemaps and sitemap indexes. It resolves relative links against the map containing them and ignores duplicate addresses, private routes, assets and unrelated hosts. It treats trailing slashes, fragments and query strings as variations of the same page. When the editor already knows the source file for a page, a sitemap entry keeps that connection.

One lookup reads up to 24 maps, 2 MiB each, with an eight-second limit and room for 10,000 distinct page paths. A missing map leaves the other pages available. For larger sites, a build manifest can supply additional addresses.

## Adding routes from a build manifest

If your build produces a list of paths, a server-side route provider can add them even when the site has no sitemap. `routesFromManifest` accepts a parsed Next.js prerender manifest, an array of path strings, or a list of page objects with a `path` field. It skips route patterns such as `/parks/[slug]`.

For a Next.js server that keeps the build directory on disk, add the provider to the existing admin route.

```ts
import { readFile } from 'node:fs/promises';
import { routesFromManifest } from 'pagemancer';
import { next } from 'pagemancer/next';
import config from '../../../site-admin.config.json';

export const dynamic = 'force-dynamic';
export const { GET, POST, PATCH, DELETE, OPTIONS } = next(config, process.env, {
  routes: [
    async () => {
      try {
        const json = await readFile('.next/prerender-manifest.json', 'utf8');
        return routesFromManifest(JSON.parse(json));
      } catch {
        // The local development server can start before the first build.
        return [];
      }
    },
  ],
});
```

Keep the manifest on the server. The provider returns only public page paths to the editor.
