# For coding agents and developers

This site has a `/pagemancer` page. The owner changes words and pictures there. Their edits are small exact changes to the same files you work on, saved as Git commits. Nothing is stored anywhere else.

Paste the block below into the project's `AGENTS.md` or `CLAUDE.md`.

```md
## The owner edits this site at /pagemancer

- Pull before you start. The owner's edits arrive as commits on the main branch with messages like "Edit the home page" or "Change wording in Home".
- Do not put back older wording. If the text in the files differs from what you remember or from a design file, the files are right.
- Write repeated cards and list items either one after another in the markup or as a list of plain values that the page maps over. Owners can copy, move and remove both kinds. A list built by a function or fetched from a service can only be changed in code.
- Give each section its own element or component on the page, next to the others. Owners can then rearrange them.
- Keep one file per page, named in the framework's folder routes or once in the route list. Owners can then copy and delete pages.
- Keep text the owner should be able to change as plain text: in the markup, in a string, or in a JSON, YAML or Markdown file. A sentence glued together from several values in code cannot be edited by clicking.
- Reformatting a whole file is fine. The owner's unpublished edits are carried over to the new version.
- Pictures the owner uploads go to the media folder named in the admin settings. Do not rename or tidy that folder without checking where the files are used.
- Do not edit or delete `site-admin.config.json`, the configured editor route or function, or the `site-admin-state` branch.
```

## How the editor finds text

On HTML sites it reads the page files directly.

On sites built from components it reads the source folders, finds every piece of text a person would read (markup text, strings in data, JSON, YAML, Markdown, front matter, attributes such as `alt`, `title` and `placeholder`), and matches what is on the rendered page back to the place it came from. When the same words appear in more than one place it asks the owner which one they mean.

Text it cannot trace to one place is shown as not editable, with a way for the owner to ask for the change.

## If both sides change the same file

The owner's unpublished changes are kept in their browser. When the file changes underneath them, the changes are replayed on the new version. Only when both changed the same words does the owner get a choice between the two.
