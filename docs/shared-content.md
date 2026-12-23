# Editing shared content

When you click words, a picture or a link, check the message next to the field. A site can reuse the same navigation, footer or list of services on many pages. Publishing one change updates every place that reads that value.

- **This page only** means the editor traced the value to a standalone page, or to the text of a post written in Markdown. Repeated uses on that page change together.
- **Shared content** or **Shared template** means several pages may use the same value. Expand the list to see the page names and addresses. A page may show a section only under certain conditions, so the list shows where to check.
- **Other pages may use this too** means the editor couldn’t establish the full list. This can happen even if it found one page.

The title, description and other front matter of a post count as shared, because lists of posts show them too. On an Astro site, so does the text of posts that another page shows in full. When you click the text of a post on any other page, the editor counts that page too. A Markdown file with no page of its own also keeps the warning.

If the same words appear in several places, choose the one you want to edit. For example, a link in a shared menu and a link on the home page can both say “Plan your visit.” Choose the home page link to leave the menu alone. Words that several posts repeat are not a question on a post's own page: the change goes to that post. If the site has just one shared value and you want a different version on one page, use **Ask for a change**.

## Before publishing

Open **Review and publish**. You can switch a change off and keep it as a draft. For shared changes, confirm that you want to update the content everywhere it appears. Replacing a picture file also changes every place that uses that file.

Pagemancer checks the site again when you open the review, including after you reload the admin. If the draft, selection or page list changes, check the list again before you confirm. You can take a published change back from **History**.

## How Pagemancer finds the pages

The source reader collects imports while it scans text. It follows local imports, re-exports, literal dynamic imports and common path aliases. It also checks which pages inherit layouts, including nested layouts. It matches templates with variable addresses against the [discovered pages](discovery.md).

The check works at the file level. A component can use just one field in a larger data file. The list may include other pages that use that file. Custom routing, computed imports, conditional layouts and data from other services can leave gaps. If the editor can’t trace a sentence to editable text, it leaves that sentence alone.
