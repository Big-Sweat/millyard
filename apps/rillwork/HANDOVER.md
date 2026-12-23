# Rillwork: where it stands and how to go on

Rillwork is Millyard's flow program: a finite-volume solver with its own mesher, page, native processor core and graphics card solver. This note is for whoever
works on it next, person or Claude. `CONTRACT.md` explains how the parts fit together: read it before you change the solver, the page or the add-ons.

**Version in this folder: 0.3.8.** It replaces the first version that was in `apps/rillwork`.

## Run it

```sh
npx serve apps/rillwork                      # in a browser: one core, no graphics card
node apps/rillwork/tests/restart.js          # the engine in plain Node, with the native core for this computer
node apps/rillwork/tests/tunnel/car.js 25    # a real case: the Ahmed body, with the graphics card if there is one
```

There is no build step for the page or the engine: edit a file and reload.

| Folder | What's in it |
|---|---|
| here | the page (`app.js`, `schema.js`, `gfx.js`, ...) and the engine (`mesh.js`, `solver.js`, `worker.js` and the physics files). `parts.json` is the load list |
| `core` | the processor core in C, `build.sh`, and the finished files for four systems in `bin`. `native.js` connects it |
| `gpu` | the graphics card solver in OpenCL and C, `build.sh`, and the finished files in `bin`. `gpu.js` connects it |
| `desktop` | the desktop program and the installer build |
| `step` | the CAD reader (occt-import-js, LGPL, unmodified) |
| `tests` | see below |

### Build the native parts

`pip install ziglang==0.17.1`, then `core/build.sh` or `gpu/build.sh`, with a system name (`win-x64`, `mac-arm64`, `linux-x64`) to build only that one. Both build for every system from any system with a shell.
Commit the source and the finished files together: a finished file that is older than its source is refused, and the program then solves in JavaScript only.

### Build the installers

On Linux or in WSL, with `makensis`, `rsvg-convert`, `zip`, `unzip`, Node 20 or later and Python with Pillow:

```sh
apps/rillwork/desktop/build.sh apps/rillwork out win-x64 mac-arm64
```

The version number is in `desktop/package.json`. To sign the Mac program, `desktop/sign-mac.sh` runs on a Mac with your Apple Developer certificate; `desktop/build/notes/mac-signing.txt` has the steps.
Never put a certificate, a key or a password in this repository.

## Before you call a change finished

1. `node apps/rillwork/tests/restart.js`: every example has to give the same numbers after Initialize. This caught a real fault: runs that followed a failed run failed too.
2. `node apps/rillwork/tests/prints.js > after.txt`, and compare with the list from before your change. Ordinary cases should stay the same to the last digit unless you meant to change them. (Different processors may differ, so make both lists on one computer.)
3. Anything that touches external flow: `tests/tunnel/car.js` for 25 and 35.
4. If you edit a function in `solver.js` that the native core or the card replaces, the program notices by a fingerprint and stops using the fast version. Change the C or OpenCL version the same way, then update the fingerprint (`KNOWN` in `native.js`, `PRINTS` in `gpu.js`). The console says which one no longer matches.
5. A new formula needs a check against a published or hand-worked value, with its source. The built-in ones are in `checks.json` (Help > Checks in the program). They show measured numbers, so measure again when something changes them.

## Measured so far

130 built-in checks against exact solutions, published measurements and other codes: 124 are within 5%, all within 10%. They cover pipes and plates, bars and foils, natural convection, shocks,
free surfaces, melting, particles, moving bodies, flames, solids and file exchange. The weakest are friction on a flat plate with the k-epsilon family (8 to 9% low) and a rough pipe with Spalart-Allmaras (9% high).

**The Ahmed body, a simplified car, at 40 m/s.** Measured in the tunnel of Graz University of Technology (Meile et al., CFD Letters 3(1), 2011). Steady k-omega SST.

| Rear | Cells | Drag, ours | Drag, measured | Lift, ours | Lift, measured |
|---|---|---|---|---|---|
| 35 degrees | 1.6 million | 0.308 | 0.279 | 0.088 | 0.004 |
| 35 degrees | 4.8 million | 0.291 | 0.279 | 0.053 | 0.004 |
| 25 degrees | 1.6 million | 0.312 | 0.299 | 0.277 | 0.345 |
| 25 degrees | 4.8 million | 0.300 | 0.299 | 0.190 | 0.345 |

Drag is within 5% on the finest mesh. Lift isn't there yet. On the 25 degree rear it moves away from the measurement as the mesh gets finer, so the match in drag there is partly luck.

The likely reason is the model rather than a fault: on the 25 degree slant the air is on the edge between staying on and letting go, and steady k-omega SST is known to let go too early. That still has to be shown here,
by comparing the flow over the slant with the published velocity profiles, and by a run with SST-DES.

**Speed,** on a laptop with a 24-thread Core Ultra 9 275HX and an RTX 5070 Ti with 12 GB: 4.8 million cells take about 0.18 s an iteration on the card. The card needs about 1.2 kB a cell and the computer about 2.8 kB a cell, so 12 GB of card memory holds roughly 9 million cells.

## What the graphics card can run

Whole steady iterations run there for liquids and slow air (constant density), heat at constant density, and ideal gases from slow to supersonic, with laminar flow, SST k-omega or Spalart-Allmaras.
Boundaries: velocity, pressure and far-field inlets, pressure outlets, symmetry, and walls with a fixed temperature, a heat flux or convection.

On small cases that settle, forces, heat and mass flow match the processor to 5 or 6 digits. A new kind of case is compared with one processor iteration first, and goes to the processor if they differ
(the console line starts "Graphics card: an iteration there differs"). **Heat and gas on the card have so far only run on a stand-in in software, not on a real card.**

Not on the card yet: k-epsilon, unsteady flow, inviscid flow, solids, radiation, gravity in a gas, gas in a closed volume, and tables on open boundaries.

Those run on the processor, and the console says why.

## Known problems

- **Transonic flow has no settled comparison yet.** Mach 2 ramps and shock tubes are right, but no wing at Mach 0.7 to 0.85 has been checked against a measurement.
- The mesher can't make cells finer on chosen faces. Work on it is under way (see below). Until then thin wings on large aircraft are too coarse.
- The Mixing Tee example stops improving before its residuals reach the usual limit. Its flows are right.
- One solve runs on one card. Several cards aren't used together.
- Boundary zones can't be renamed in the program.
- The browser version has no list of recent files.
- XY Plot keeps a line after its source is deleted. The checks table is too wide for phones.
- Two very flat cells (quality 0.02 to 0.03) are left on one 4 million cell test mesh. The solver copes with them.
- The Millyard launcher runs this program in its own shell without the processor core and the card. The full desktop version is built from `desktop` here.

## What's next, in this order

1. **Local sizing**: finer cells on named faces and edges, half models with a symmetry plane, and wall layers that stay whole where the size changes.
2. **NASA's Common Research Model**, wing and body, from the Drag Prediction Workshop: Mach 0.85, chord Reynolds number 5 million, lift coefficient 0.5. The workshop's codes give 253 to 255 drag counts. The geometry is free from NASA; don't commit it here.
3. **Lift on the car**: velocity profiles over the slant, SST-DES, then the DrivAer car (geometry on request from TU Munich).
4. **k-epsilon and unsteady flow on the card**, less memory per cell, several cards on one case.
5. **What Fluent has and this doesn't**, in this order: laminar to turbulent transition, sliding mesh, cavitation and boiling, radiation with sun, detailed flame chemistry, real gases, noise. Each needs its published check before it counts as done.
6. **How far off could this be?** A range on every result, from two or three meshes.
7. Let the Millyard launcher use the native core and the card, so there is one desktop shell and not two.

## Rules worth keeping

- Rillwork is original work. No screens, icons, help text or code from Ansys or anyone else. Ordinary engineering words are fine.
- Every number shown as accuracy is one we measured. If a result is off, say how much.
- The JavaScript solver is the reference. The C core and the card make it faster; they don't change what it does.
- Results must not depend on the number of threads.
- Don't commit models or meshes that belong to someone else.
