# Extending Pagemancer

Start with the existing host integration. Pass the parts you want to replace to that site’s server code. Keep credentials in the host environment and use the JSON settings file for data. Pagemancer never loads executable plugins from site settings.

## Choose an entry point

| Import | What it provides |
| --- | --- |
| `pagemancer/core` | Build an admin with your own stores. Includes the browser app and a Fetch request handler. |
| `pagemancer/source` | Find wording, apply exact edits, trace shared content and read framework routes. |
| `pagemancer/auth` | Built-in account and session provider, password checks and public account fields. |
| `pagemancer/local` | Git storage for a writable folder and a file store for account data. |
| `pagemancer/github` | GitHub storage and a separate branch for account data. |
| `pagemancer/setup` | Detect a project, check compatibility and [review or apply an installation](setup.md). |
| `pagemancer/next` | Next.js App Router handlers. |
| `pagemancer/web` | A Fetch handler for hosts that support the required Node APIs. |
| `pagemancer/node`, `pagemancer/vercel` | A Node request and response handler for a site that saves to GitHub. |
| `pagemancer/hub` | Several separately configured sites on one server. |
| `pagemancer` | The main Node entry, including local server helpers. |

## Add a page source

A developer who already has a route list can pass a function to the host. Each function sees the pages the earlier ones found. An existing file association takes precedence over a new URL.

```ts
import { next } from 'pagemancer/next'
import { routesFromManifest } from 'pagemancer/source'
import settings from '../../../site-admin.config.json'
import paths from '../../../public-pages.json'

export const dynamic = 'force-dynamic'
export const { GET, POST, PATCH, DELETE, OPTIONS } = next(settings, process.env, {
  routes: [() => routesFromManifest(paths)],
})
```

Use a JSON array of public paths or a [supported build manifest](discovery.md). If an optional file might be missing, return an empty array until it exists. Only pass page paths that visitors can open. Pagemancer reads public sitemaps separately in the browser.

## Make a component editable

Use a component when someone needs to change how an interactive part of a page starts. A visitor schedule might have a default entrance, an opening time and a button label. The site still owns the calculations and rendering.

1. Give the component a flat JSON file in an editable source directory. Keep each value a string, including times. Use one file per component.
2. Put `data-pagemancer-component="hours"` on the component's outer element. Use the same ID in the server settings.
3. Pass the component list in the host's modules argument. This example uses the Next.js adapter.

```ts
const components = [{
  id: 'hours',
  label: 'Visiting hours',
  file: 'src/content/hours.json',
  fields: [
    { key: 'start', label: 'Opening time', type: 'time' },
    { key: 'area', label: 'Starting entrance', type: 'select', options: [
      { value: 'A', label: 'North' }, { value: 'B', label: 'West' },
    ] },
    { key: 'title', label: 'Button text', maxLength: 40 },
  ],
}] as const

export const { GET, POST, PATCH, DELETE, OPTIONS } = next(settings, process.env, { components })
```

The matching file might contain `{ "start": "09:00", "area": "A", "title": "Plan a visit" }`. Define a field for every key. Types are `text` (the default), `textarea`, `time` and `select`. Set `group` to add a heading above related fields. Select values and 24-hour times are checked again on the server, and blank fields cannot be published. Keep the ID unique and use lowercase letters, digits and hyphens, starting with a letter.

4. Render the published JSON on the site. For a live preview, listen for `pagemancer:preview` on the marked element. Call your own renderer with `event.detail`, which contains the fields for that component. Announce readiness after attaching the listener so a draft also appears when the component loads late.

```js
function connectPreview(element, renderValues) {
  const show = event => renderValues(event.detail)
  element.addEventListener('pagemancer:preview', show)
  element.dispatchEvent(new CustomEvent('pagemancer:ready', { bubbles: true }))
  return () => element.removeEventListener('pagemancer:preview', show)
}
```

Keep previews in memory. Never save or publish from the event handler. Use text bindings for labels. In Edit mode, click the component or its toolbar button. Switch to Browse to try it as a visitor. The regular draft, review, Git and Undo controls apply.

By default, a compiled site picks up a change at the next build. A host can also serve the published values directly. Read only the approved file from a confirmed commit and check it with `componentValues(spec, jsonText)` from `pagemancer/core`. It returns `null` for invalid settings. Keep the last working values while the server checks for changes. A storage module can return `live: true` alongside the commit once visitors can get every change in that publish. Leave it unset for a mixed or pending release.

## Let editors arrange sections

A layout gives editors a set of sections they can move without changing the markup or the contents of a section. Choose **Arrange** in Edit mode. The editor zooms the page out to bring the sections within reach. Drag a section on the page or in the list, or use a row's arrows. Hold it near the top or bottom edge to scroll a longer page. Escape cancels a drag. **Undo** reverses a move. **Restore published order** resets the whole list. Review and publish when the page looks right.

Register a layout in the same `components` array as your other fields. Use a dedicated JSON file, a unique ID and one field named `order`.

```ts
const layout = {
  id: 'visit',
  label: 'Visit page sections',
  file: 'src/content/visit-order.json',
  fields: [{
    key: 'order',
    label: 'Section order',
    type: 'order',
    options: [
      { value: 'map', label: 'Map' },
      { value: 'hours', label: 'Opening times' },
      { value: 'trails', label: 'Hiking trails' },
    ],
  }],
} as const
```

Start with `{ "order": "map,hours,trails" }` in the file. Each ID must appear once. Pick stable IDs with letters, digits, hyphens and underscores. Keep navigation and other fixed elements outside the group. The zoom is a temporary `transform` on the page's `body`. It comes off when Arrange closes and never reaches the saved site.

```html
<main data-pagemancer-layout="visit">
  <section data-pagemancer-section="map">...</section>
  <section data-pagemancer-section="hours">...</section>
  <section data-pagemancer-section="trails">...</section>
</main>
```

Render the sections as direct children in the saved order. Connect the preview listener above to the group and use `event.detail.order.split(',')` to update the order in the site's renderer. In React, key each child by its ID so a move preserves input values. Validate the order before rendering, and use a complete default list if the data is missing or invalid. The server checks the same rule before saving. Owners can always arrange sections. Set `editor.structure` to `false` to restrict other editors.

## Use another host

A host that already receives standard Request objects can pass each one to the admin. Use the same instance for requests to the same site. This example uses a writable checkout, with sign-ins stored outside the directory the site serves.

```ts
import { createAdmin } from 'pagemancer/core'
import { createLocalStorage, createFileState } from 'pagemancer/local'

const admin = createAdmin(
  { basePath: '/pagemancer', kind: 'source', sourceDirs: ['app', 'components', 'lib'] },
  { secret: process.env.SITE_ADMIN_SECRET!, setupCode: process.env.SITE_ADMIN_SETUP_CODE! },
  {
    storage: createLocalStorage({ dir: process.cwd() }),
    state: createFileState(process.env.SITE_ADMIN_DATA_DIR!),
  },
)

export function handleAdmin(request: Request) {
  return admin.fetch(request)
}
```

Mount the handler at `/pagemancer` and all paths below it. Keep the original method, URL, headers, request body and response headers including cookies. The server needs Node-compatible crypto. File storage also needs a writable disk and Git. A compiled site must rebuild after a publish.

## Swap a single part

The `SiteModules` type comes from `pagemancer/core`. Pass it as the third argument to `next`, `web`, `vercel`, `node` or `fromConfig`. For a local server use `startServer({ ...options, modules })` or the fourth argument of `loadSite`. A hub accepts `modules` per site. The lower-level `createAdmin` requires both stores. Each host supplies its own defaults for omitted parts.

- **Storage** reads files and history, checks the base version of every file before writing, commits a whole batch together, and can undo a change without overwriting later work. Use the provider's name for `kind`.
- **StateStore** reads and atomically updates account data and change requests. Keep it private. Give each site its own state and session secret.
- **AuthProvider** handles accounts, sign-in, roles, sessions and invitations. Supply an instance as `auth`. The default is `new Auth(state, secret)`. To replace session management, implement `verify`, `sessionFor` and optionally `logout` on a subclass. `login` also receives the visitor's address and, when `knownFor` is implemented, a value that shows the browser signed in to that account before. A replacement has to limit wrong passwords itself. Providers can specify cookie lifetime in seconds with `maxAge`. The account returned by verification determines what a request may do.
- **FrameworkAdapter** receives storage and source directories and returns a `SourceReader`. Start from `createSourceReader(storage, dirs)` and override only the methods that need different behavior. Keep indexing, reading and applying changes consistent. Return an impact map if you can trace shared wording. Without one, the editor asks the user to check shared changes.
- **RouteProvider** adds public page addresses to a source site. If the built-in reader understands your files, this is often the only extension you need.

Check the TypeScript declarations for the complete method signatures. The module tests exercise the same replacements through multiple host integrations.
