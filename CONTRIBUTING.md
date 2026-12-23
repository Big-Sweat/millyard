# Contributing

Thanks for helping. Bug reports, wrong numbers, ideas, documentation and code are all welcome.

## Run it from source

You need [Node 22 or newer](https://nodejs.org) and nothing else.

```sh
git clone https://github.com/Big-Sweat/millyard.git
cd millyard
node apps/cribwork/serve.js        # then open http://localhost:8642
```

There is no build step. The apps are plain scripts: edit a file, reload the page.

For the desktop version:

```sh
cd apps/cribwork/desktop/native && npm install && npx node-gyp rebuild   # the multi-core engine, needs a C compiler
cd ../../../../desktop && npm install && npm start
```

That opens the launcher. To run a program from your copy instead: `node build.js cribwork && npx electron .`

**Adding a program:** put it in `apps/<name>` as plain web files with an `index.html`, describe it in `desktop/apps.json`, and add an icon to `desktop/icons`. The launcher offers it from the next release on.

## Where things are

| Folder | What's in it |
|---|---|
| `apps/cribwork` | Stress, vibration, heat, buckling and impact. `CONTRACT.md` explains how its parts fit together: read it before changing the solver. |
| `apps/rillwork` | Flow and heat transfer |
| `desktop` | The launcher, the shell the programs run in, and the installer settings |

## Before you open a pull request

- Run the checks: `node apps/cribwork/tests/all.js`, and `node apps/cribwork/tests/verify/run.js` if you touched anything that affects numbers.
- If you change a formula, an element or a material, add a test against a hand calculation or a published value, and say where the value comes from.
- If you change something people see, include a screenshot in light and dark.
- Keep pull requests to one change each. Small ones get merged faster.

## Two firm rules

1. **Only your own work, or work with a license that allows it.** Never paste code from GPL or AGPL projects, or from textbooks and papers whose license doesn't allow it. Writing your own code from a published method is fine; name the method.
2. **Don't copy other products.** No screens, icons, artwork, wording or manual text from commercial packages. Reading people's own files and using the words engineers share is fine.

By contributing you agree that your work is licensed under MIT or Apache-2.0, at the user's option, like the rest of the project.

## Reporting a wrong result

This matters more than anything else here. Use the bug form, attach the project file, and say what the answer should be and how you know.
