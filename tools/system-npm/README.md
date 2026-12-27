# system-npm

An empty package that takes the place of `npm` in `node_modules`.

`@semantic-release/npm` depends on the `npm` package only so that it can run the
`npm` command. That installs a second copy of npm with its own bundled
dependencies. Bundled dependencies can't be updated or overridden from this
repository, so every advisory against them stays open until npm ships a new
release.

The `overrides` entry in the root `package.json` points `npm` here instead. The
plugin then runs the `npm` on `PATH`, which `.github/workflows/release.yml` pins
before it installs anything.

Remove this directory, the `npm` entry in `devDependencies` and the one in
`overrides` if `@semantic-release/npm` stops depending on `npm`.
