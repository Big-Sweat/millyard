# Sheenwork

How strongly does a shape reflect radar? Open an STL or STEP file, confirm its size, and sweep the angle or the frequency, in HH and VV, with the receiver beside the radar or somewhere else. The shape is metal, bare or under a coating of up to eight layers whose thickness, permittivity and permeability you type in.

There are two solvers, and the Solver page says which one suits the case.

- **Rays**: physical optics with bouncing rays and edge diffraction, for shapes much larger than the wavelength. Wrong for small shapes and weak edge-on or nose-on.
- **Full-wave**: the method of moments, for small shapes and low frequencies. It leaves nothing out, but memory grows as the fourth power of frequency. The page forecasts memory and time, and won't start a solve that doesn't fit.

A coating covers the whole shape, and its outside is the shape's surface. Both solvers treat it as flat, so a thick coating on a small shape is rough. Full-wave can only coat solids, and rays handle coated edges by a rule of thumb.

The Checks page shows how far off each one is, misses included.

It uses every processor thread. Full-wave solves of more than 4,000 unknowns also use the graphics card, through WebGPU, when it has room and is quicker. If the card fails part way, the processor finishes the job. To leave the card alone, choose Processor under Hardware on the Solver page, or start the window with `--no-card`, which keeps drawing off it too. The heavy processor loops are C compiled to WebAssembly, one file for Windows and Mac. The compiled file is in the repo, so a compiler is only needed after changing `src`:

    CC=/path/to/clang sh src/build.sh              # any clang that can make wasm32


    node serve.js                                  # in a browser, http://localhost:8644
    cd desktop && npm install && npm start         # the desktop window
    node tests/all.js                              # engine tests, against hand calculations
    node tests/verify/run.js [text in the id]      # accuracy checks against published values, as on the Checks page
    cd desktop && npm test                         # opens the app unseen, solves, runs the checks, works the controls
    cd desktop && npm run dist                     # an installer for this computer, in desktop/out

The installers aren't signed, so Windows and Mac warn before opening them the first time. A Mac installer has to be made on a Mac; `.github/workflows/sheenwork.yml` makes and tests both on GitHub when Sheenwork changes on `main` or in a pull request, or when started by hand.

If `npm install` skips Electron's download step, run `node node_modules/electron/install.js` in `desktop`.

| File | What's in it |
|---|---|
| `js/base.js` | Name, constants, units and sign conventions |
| `src`, `js/fast-wasm.js`, `js/fast.js` | The compiled engine: its C source, the generated file, and its loader |
| `js/coat.js` | What a stack of layers on metal reflects, at any angle |
| `js/mie.js` | Exact answer for a metal sphere, bare or in layers |
| `js/po.js` | Physical optics over one triangle, and for a plain sphere |
| `js/mesh.js` | Joins triangles into a shape: outward sides, sharp edges, and a tree for fast rays |
| `js/solve.js` | The solver: shadows, bouncing rays, edge diffraction |
| `js/remesh.js` | Cuts a shape into even triangles for the full-wave solver |
| `js/mom.js` | The full-wave solver, run by all threads together |
| `js/card.js`, `js/cardworker.js` | The same solve on the graphics card, and the worker that runs it |
| `js/map.js` | Which parts reflect the most |
| `js/io.js`, `vendor` | STL and STEP files. `vendor/occt-import-js` reads STEP and is LGPL-2.1; its license files sit beside it |
| `js/shapes.js` | Sphere, plate, cylinder, corner reflectors, and the public benchmark shapes: NASA almond, ogive, double ogive, cone-sphere |
| `js/checks.js`, `js/bench.js`, `js/coats.js` | Every accuracy check, with its source. The almond data is from the Austin RCS Benchmark Suite; its license is in `vendor` |
| `js/help.js` | The help pages |
| `js/worker.js`, `js/ui.js`, `js/view.js`, `js/app.js` | Solver workers, page helpers, 3D picture, the window |
| `desktop` | Its own small desktop shell, so the launcher stays as it is. `graphics.js` reads the card's name and memory, and `builder.json` describes the installers |

A measuring and learning tool. It has no shape optimizer or coating designer.
