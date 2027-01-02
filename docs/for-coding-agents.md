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
- Keep colors, fonts, spacing, corner radius and motion timings as CSS variables on `:root` in the stylesheet, and use those variables in the rules. The owner can then adjust each one under Design. A value written straight into a rule can only be changed in code.
- Reformatting a whole file is fine. The owner's unpublished edits are carried over to the new version.
- Pictures the owner uploads go to the media folder named in the admin settings. Do not rename or tidy that folder without checking where the files are used.
- Do not edit or delete `site-admin.config.json`, the configured editor route or function, or the `site-admin-state` branch.
```

## Running the commands from a script

Every `npx pagemancer` command prints one sentence when it can't go on and exits with a status you can branch on. It never asks a question when its input is not a terminal.

| Exit status | Meaning |
| --- | --- |
| 0 | Done, or a review with nothing to fix |
| 1 | Something has to be fixed first. The sentence names it: an item marked `Fix`, an unknown option with the closest real one, a folder that is not there, a setting the [settings file](settings.md#how-the-file-is-checked) does not have |
| 2 | `npx pagemancer setup` had files to write and was not given `--yes`. Nothing was written. Run it again with `--yes`, or with `--dry-run` to only review |

- `npx pagemancer doctor --json` prints the plan, with `blockers`, `warnings` and `files`. With blockers, fix them and run doctor again. Setup writes nothing while one is left.
- At the top of a workspace the command names the folders that hold a site. Run it inside one of them.
- Do not add settings the [table](settings.md) does not list. An unknown or misspelled setting stops every command that reads the file. Put a note under a name that starts with `_`.
- `npx pagemancer help <command>` prints the options of one command.
- Stopping `npx pagemancer` with Ctrl+C, SIGINT or SIGTERM also stops the dev server it started.

## When a publish has not reached the remote

On a server that saves to a local checkout and pushes to a remote, a publish can be saved but not sent: the owner sees "Your change is saved, but it is not on the live site yet". The commit is in the checkout on the server. If the remote was only out of reach, it is pushed again by itself. If you changed the same lines, the admin does not merge for you. Go to the checkout on the server, bring your commits and the owner's together there, and push. Keep the owner's wording unless they say otherwise.

While a merge, rebase, revert or cherry-pick that you started is unfinished in that checkout, the admin publishes nothing and touches nothing. Finish it or abort it.

## How the editor finds text

On HTML sites it reads the page files directly.

On sites built from components it reads the source folders, finds every piece of text a person would read (markup text, strings in data, JSON, YAML, Markdown, front matter, attributes such as `alt`, `title` and `placeholder`), and matches what is on the rendered page back to the place it came from. When the same words appear in more than one place it asks the owner which one they mean. On the page of a Markdown post, that post's own file comes before other posts that say the same.

It also finds a sentence that is split on the page by a link or an animation, a sentence with a value filled in (the words around the value can be changed), and prices or counts stored as plain numbers next to other wording.

Text it can't trace to one place is shown as not editable, with the reason and a way for the owner to ask for the change.

### Make more of the site editable

`npx pagemancer doctor --url http://localhost:3000 --json` opens every page and lists what can't be changed. `pages[].fixed[]` has the text, a reason in `why`, and the `file` and `line` when there is one:

| `why` | What it means | What helps |
| --- | --- | --- |
| `pieces` | The code joins the sentence from several strings | Write the whole sentence as one string or between tags |
| `part` | The page shows some of a longer text | Keep the part that is shown as its own string |
| `changed` | The code rewrites the words before showing them | Store them the way they are shown |
| `code` | The words are in a spot the editor leaves alone | Move them into markup or a data file |
| `folder` | The file is outside `sourceDirs` | Add the folder to the settings |
| `file` | The editor doesn't change this kind of file | Keep the words in a component, Markdown, JSON or YAML |
| `older` | The files say nearly the same | The files and the running site are different versions. Update one of them |
| `number` | A number, a date or a sign | Usually nothing |
| `none` | The words aren't in the files | They come from a database or another service |

`pages[].cause` is there when one thing is wrong with the whole page. Owners can paste you the same findings from the editor with **Copy for your coding agent**. Check what was found before you rely on it, and change no wording.

## If both sides change the same file

The owner's unpublished changes are kept in their browser. When the file changes underneath them, the changes are replayed on the new version. Only when both changed the same words does the owner get a choice between the two.
