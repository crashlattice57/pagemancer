## Publish a post on pagemancer.com

Save one Markdown file in `website/posts/`. Use lowercase letters, numbers and hyphens in the filename. For example, `park-maps.md` becomes `/blog/park-maps/`. Start the file with these lines. Only the first three fields are required.

```md
---
title: Editing a park map
description: How to replace a map and check the change before publishing.
date: 2026-12-18
updated: 2026-12-20
cover: /static/art/book.webp
cover_alt: An open book
primary_keyword: edit a park map
---
```

Put cover files in `website/static/`. Add `fit_tables: true` when every table has short cells, so it fits a phone without a sideways swipe. The keyword appears in the source file on GitHub. The site and feed leave it out. Write the post below the second `---`. The title is the page heading. Use `##` for sections, a language on each code fence and `## FAQ` with a `###` heading for each question.

In the sitemap a post has the date from these lines. Every other page gets a new date when its own title, description or words change. The build reads the earlier dates from `website/out/sitemap.xml`, so keep that folder between builds.

Build from the repo root and check `website/out/`. Commit and push the post and its pictures. Run the last two commands from the deployment folder that contains `tools/domain/`. Announce only after the new page is live.

```sh
capped -m 4G -- npm run build --prefix website
capped -m 4G -- tools/domain/deploy.sh
sudo python3 tools/domain/search.py announce
```
