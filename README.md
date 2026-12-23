# Millyard

Engineering simulation that runs on your own computer, free and open source.

- **Cribwork** answers *will it hold?* Stress, bending, vibration, buckling, heat, fatigue, drop tests and crashes.
- **Rillwork** answers *how does it flow?* Air and liquid, laminar and turbulent, with heat.

> **Early version.** It's good for learning, quick checks and comparing against other tools. Nobody has certified it. Don't use it to sign off on anything that could hurt someone.

![Cribwork showing stress in a shelf bracket](docs/images/cribwork-analyze.png)

## Get it

**[Download Millyard for Windows, Mac or Linux](https://github.com/Big-Sweat/millyard/releases)**. It's a small launcher that installs, updates and opens the programs. There's a separate Mac build for Apple silicon. The first start shows a security warning because it isn't signed yet. The release page says how to get past it.

![The Millyard launcher with Cribwork and Rillwork installed](docs/images/millyard.png)

**Or run it in a browser**, with nothing to install except [Node](https://nodejs.org):

```sh
git clone https://github.com/Big-Sweat/millyard.git
cd millyard
node apps/cribwork/serve.js     # open http://localhost:8642
```

Your models never leave your computer.

## Cribwork

It works in the order most stress-analysis tools do: geometry, materials, connections, mesh, supports and loads, solve, results.

| Workspace | For |
|---|---|
| **Analyze** | The full tool |
| **Quick** | Push and pull a simple shape and watch the stress update |
| **Impact** | Drops, crashes, crushing and projectiles |
| **Commands** | Typed commands and scripts, with loops and tables |

**Solves:** static stress with large deflection, plasticity, rubber, contact with friction and bolt preload; natural frequencies, harmonic, transient, shock spectrum and random vibration; buckling; steady and transient heat; fatigue life; topology optimization; explicit impact.

**Opens:** STEP, IGES, STL, 3MF, OBJ and PLY parts, and meshes or decks from Abaqus, Nastran, Gmsh, APDL-style and LS-DYNA keyword files. Decks come across in part, and it lists what it couldn't read.

### How accurate is it?

Every change is checked against published benchmarks and hand solutions. A few of them:

| Problem | Published | Cribwork | Difference |
|---|---|---|---|
| NAFEMS LE1, elliptic membrane | 92.7 MPa | 93.3 MPa | +0.7% |
| NAFEMS LE10, thick plate | −5.38 MPa | −5.46 MPa | +1.4% |
| NAFEMS LE11, heated cylinder and sphere | −105 MPa | −104.6 MPa | −0.4% |
| NAFEMS T4, heat with convection | 18.3 °C | 18.27 °C | −0.2% |
| NAFEMS FV32, tapered plate, first frequency | 44.62 Hz | 44.62 Hz | 0.0% |
| NAFEMS FV52, thick plate, first frequency | 45.90 Hz | 43.92 Hz | −4.3% |
| Scordelis-Lo roof | 0.3024 | 0.3021 | −0.1% |
| Taylor bar impact, final length | 21.4 to 21.5 mm | 21.53 mm | within 0.6% |

The FV52 gap comes from how the edges are held. The rest are in [`apps/cribwork/tests/verify`](apps/cribwork/tests/verify), with sources.

### How fast is it?

The desktop app solves on every core, and on the graphics card when the model is large enough to gain from it. The browser version has one core, plus the graphics card where the browser allows it.

One load on a solid block with 174,960 equations, iterative solver, measured on GitHub's Apple silicon test machine (3 cores and a virtual graphics chip):

| Solving on | Time |
|---|---|
| One core, as in a browser | 10.7 s |
| Graphics chip | 4.5 s |
| All 3 cores, desktop app | 0.85 s |

**Test the speed** in Preferences runs the same comparison on your computer.

### What it can't do yet

No layered composites, creep, crack growth, acoustics, electromagnetics, cyclic symmetry or submodels. It doesn't read native CAD files or other programs' project files. Triangle shells are weak on thin curved parts, so prefer quads.

## Rillwork

![Rillwork showing swirls behind a round bar](docs/images/rillwork.png)

A finite-volume flow solver with its own mesher, in the order flow engineers expect: mesh, models, materials, boundaries, methods, run, results.

```sh
npx serve apps/rillwork
```

## Contribute

Yes please. [CONTRIBUTING.md](CONTRIBUTING.md) gets you running in about two minutes, with no build step. The most useful thing you can send is **a wrong answer**: a model, what you expected, and how you know.

## License

[MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), whichever you prefer. Third-party parts keep their own licenses, listed in [NOTICE](NOTICE).

Millyard isn't affiliated with or endorsed by any other software company. Product names appear only to say which files it can open.
