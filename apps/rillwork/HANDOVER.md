# Rillwork: where it stands and how to go on

Rillwork is Millyard's flow program: a finite-volume solver with its own mesher, page, native processor core and graphics card solver. This note is for whoever
works on it next, person or Claude. `CONTRACT.md` explains how the parts fit together: read it before you change the solver, the page or the add-ons.

**Version in this folder: 0.3.9.** It replaces the first version that was in `apps/rillwork`.

## Run it

```sh
npx serve apps/rillwork                      # in a browser: one core, no graphics card
node apps/rillwork/tests/restart.js          # the engine in plain Node, with the native core for this computer
node apps/rillwork/tests/tunnel/car.js 25    # a real case: the Ahmed body, with the graphics card if there is one
node apps/rillwork/tests/run.js case.rillwork 2000 cells=230 finer=wing*:3    # any saved case, with changed mesh settings, without the window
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

| | Whole iteration on the card | Stays on the processor |
|---|---|---|
| Size | from 20,000 cells, if the card is faster in the timing at the start | smaller cases |
| Flow | steady | unsteady |
| Turbulence | laminar, SST k-omega, Spalart-Allmaras | k-epsilon, inviscid, Kato-Launder limiter |
| Fluid | constant density or ideal gas; constant viscosity or Sutherland | other density or viscosity models, properties that change with temperature or shear, tracers |
| Heat | energy equation, friction heat, walls with a temperature, a heat flux or convection | solids, joined walls, radiation |
| Inlets and far field | velocity and pressure inlets; far field (gas) | mass-flow inlets, tables on open boundaries of a gas, boundaries that change with time |
| Other boundaries | pressure outlets, walls, slip, symmetry, periodic | outflow |
| Extras | moving walls | porous zones, heat or force sources, gravity in a gas, a gas in a closed volume, axisymmetric, particles, other add-ons |
| Methods | SIMPLE, SIMPLEC | Green-Gauss gradients, central scheme |
| Cards | one | one case split over several |

In most right-hand cases single linear solves can still go to the card. The console names the reason. A new kind of case is compared with one processor iteration first, and goes to the processor if they differ
(the console line starts "Graphics card: an iteration there differs").

**On a real card** (RTX 5070 Ti laptop, against the same laptop's processor with 24 threads):

| Case | Cells | Card | Processor |
|---|---|---|---|
| NACA 0012 section, Mach 0.7, 1.49 degrees (0.3.8) | 29,172 | lift 0.23983, drag 0.008163, 4 ms a step | 0.23989, 0.008177, 11 ms |
| Tapered wing, Mach 0.7 (0.3.9) | 122,740 | lift 0.20249, drag 0.011801, 12 ms a step | the same, 48 ms |

| NASA airliner, wing and body, Mach 0.85 (0.3.9) | 1,182,011 | 65 to 100 ms a step | about 1,300 ms |

The measured drag of the section is about 0.0079 (Harris, quoted in NASA TM-100095).

**NASA's Common Research Model**, wing and body, half model, Mach 0.85, Reynolds number 5 million on the 7.005 m chord, angle 2.75 degrees, Spalart-Allmaras with wall functions:

| Cells | Lift | Drag, counts | The Drag Prediction Workshop's codes at lift 0.5 |
|---|---|---|---|
| 1,182,011 | 0.490 | 322 | 253 to 255 |

Settled after about 3,000 steps, 4 minutes on that card. Lift is right within 2%, drag is about 27% too high. The mesh is rough for this plane: the workshop's own meshes are much finer. Settings:
`mesh-part layers=5 ratio=1.25 first=0.006 levels=8 up=6 down=6 side=6 dir=+x upAxis=y floor=symmetry gap=0 max=9000 cells=160 finer=wing*:2 edges=2`; for about 3.8 million cells `cells=230 finer=wing*:3 edges=1`.

## Known problems

- **Drag of the airliner is about 27% too high** on 1.2 million cells. How much of that goes away with more cells isn't known yet.
- **Wall layers for y+ 1 aren't usable on the airliner at Mach 0.85.** They mesh, and they are calm in slow air, but the run diverges. Stay with a first layer of 6 mm and 5 layers there (y+ of roughly 60 to 80, wall functions).
  A few cells sit very unevenly against a neighbour (`tests/lopsided.js` finds them); in a gas such pairs can run away. The ready-made wing had whole rows of them past its tip until 0.3.9.
- The rear edge of a wing comes out slightly wavy where it is thinner than a cell, and its narrow rear face has almost no layers.
- Outlines of CAD parts are drawn with stray black dashes where the mesh has small steps.
- "Speed or temperature is held at its limit" in the console means a gas hit its physical bound in some cells: the mesh there is at fault, and the flow there is wrong.
- With Pseudo Time Method on Local Time Step, foils at Mach 0.7 to 0.8 wander and don't settle. Set it to Off for those. The program does so by itself when continuity stops falling.
- Without the native core (browser), transport solves can end worse than they started now and then. The native core and the card have this fixed.
- Some kernels take more than 31 buffers, which is Metal's limit for one function. Nobody has tried the card part on a real Mac yet.
- The Mixing Tee example stops improving before its residuals reach the usual limit. Its flows are right.
- One solve runs on one card. Several cards aren't used together.
- Boundary zones can't be renamed in the program.
- The browser version has no list of recent files.
- XY Plot keeps a line after its source is deleted. The checks table is too wide for phones.
- Two very flat cells (quality 0.02 to 0.03) are left on one 4 million cell test mesh. The solver copes with them.
- The Millyard launcher runs this program in its own shell without the processor core and the card. The full desktop version is built from `desktop` here.

## What's next, in this order

1. **The airliner on finer meshes**, 3.8 and about 7 million cells, at the angle that gives lift 0.5, with the drag split into pressure and friction and the pressure along the wing compared with the workshop's data. Then decide whether the cells,
   the wall functions or the scheme cause the rest. The geometry is free from NASA (Drag Prediction Workshop 6); don't commit it here. The owner has the case file `Airliner-Mach-0.85.rillwork` on his laptop.
2. **Thin wall layers (y+ 1) at Mach 0.85**: cure the very uneven neighbours at the source, then the rear edge of the wing.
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
