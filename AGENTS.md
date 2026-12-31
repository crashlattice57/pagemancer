# Working on Pagemancer

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the build, the tests and the release steps.

## What must keep working

People have automations and live sites built on these. They are a public interface, starting with version 0.8.8:

- **The install command.** `npx pagemancer`, the older `npx https://pagemancer.com/get`, `setup` after either one, and the package name `pagemancer` with its commands `pagemancer` and `site-admin`.
- **The settings file.** The name `site-admin.config.json`, every setting in [docs/settings.md](docs/settings.md), what each one does when left out, and the environment variables.
- **The command line.** Every command and option, the exit statuses 0, 1 and 2, and the field names in `--json` output.
- **The commits a publish makes.** One commit per publish, by the person who published, a blank line and the line `Site-Admin: <email>`. From 0.9.0 the line `Published-with: Pagemancer <version>` follows it, unless `git.publishedWith` is `false`. An undo starts with `Undo: `. History reads these lines, so old commits have to stay readable too.
- **The package imports.** Every entry under `exports` in `package.json` and the interfaces in [docs/modules.md](docs/modules.md).

## Version numbers

Use semantic versioning, and don't use the leading 0 as an excuse. A change that breaks an existing setup waits for the next major version (1.0.0, then 2.0.0), also when it is small.

- **Patch:** a fix. Nothing on the list above changes shape.
- **Minor:** something new. A new setting, option or JSON field is fine when an existing setup keeps working without touching it.
- **Major:** anything on the list is removed, renamed, gets another default or means something else. Put a "Moving to" note in `CHANGELOG.md` that shows the old form, the new form and the steps between them. Where possible, keep the old form working with a warning for one major version first.

A security fix that has to break something is still a major version with that note.

A release is on GitHub and on npm, always the same version. `npm run npm:publish` is the last step and `npm run npm:check` proves it, see [CONTRIBUTING.md](CONTRIBUTING.md#preparing-a-release). A release that did not reach npm is not finished, and the report says so. The same goes for a release macOS has not passed: `npm run systems:check` has to say it did.

Before a release, compare against the last one: run `npm run release:check`, then read `git diff v<last release> -- src/cli src/server/storage docs/settings.md package.json` for anything on the list. If a test that covers one of these has to change to pass, that is a breaking change.
