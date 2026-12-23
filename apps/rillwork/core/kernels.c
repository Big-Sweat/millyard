/* Everything that does arithmetic, compiled once per instruction set. ISA names the set, KSET the table it exports. */
#include "core.h"
#include "plan.c"
#include "amg.c"
#include "lin.c"
#include "grad.c"
#include "flow.c"
#include "press.c"
#include "turb.c"
#include "edge.c"
#include "more.c"

/* Signatures: first the handle (- none, P plan, A multigrid, I incomplete factors), then one group per array: type (d double, i 32-bit integer,
   b unsigned byte, s 16-bit integer, t signed byte) and least size (N cells, F faces, I interior faces, B boundary faces, Z matrix entries,
   3 three per cell, 6 six per cell, K three per interior face, * unchecked), then ? when it may be missing. */
#define NONE_Q(X)
#define NAMED(name, fn, A, Q) {name, fn, "P" A(KA_SIG), "" A(KA_NAME), "" Q(KQ_NAME)}
static const Kernel list[] = {
    {"plan", k_plan, "- i* i* d*? d*? d*? i*? i*? i*? i*? d*?", "", ""},
    {"geom", k_geom, "P dF dF dF dI dI dI dF dF dF dF dI dK bI dF dF dF dF dF dF", "", ""},
    {"order", k_order, "P iN? i*?", "", ""},
    {"amgNew", k_amgNew, "P", "", ""},
    {"amgSetup", k_amgSetup, "A dZ dN", "", ""},
    {"amgSolve", k_amgSolve, "A dN dN", "", ""},
    {"amgInfo", k_amgInfo, "A", "", ""},
    {"iluNew", k_iluNew, "P", "", ""},
    {"iluSolve", k_iluSolve, "I i* i* dZ dN dN dN? dN? dN dN? dN?", "", ""},
    {"gs", k_gs, "P dZ dN dN dN? dN? dN dN? dN?", "", ""},
    {"mul", k_mul, "- i* i* d* d* d* d*", "", ""},
    {"grad", k_grad, "P d6? dN? dN dB d3 dN? dB? d3? dN? dB? d3? dN? dN? dN? dN?", "", ""},
    NAMED("mom", k_mom, MOM_A, MOM_Q),
    NAMED("momEnd", k_momEnd, END_A, END_Q),
    NAMED("flux", k_flux, FLUX_A, FLUX_Q),
    NAMED("pcAsm", k_pcAsm, PCA_A, PCA_Q),
    NAMED("pcMean", k_pcMean, PCM_A, PCM_Q),
    NAMED("bound", k_bound, BND_A, BND_Q),
    NAMED("pcEnd", k_pcEnd, PCE_A, PCE_Q),
    NAMED("pcFaces", k_pcFaces, PCF_A, PCF_Q),
    NAMED("scalar", k_scalar, SCA_A, SCA_Q),
    NAMED("pins", k_pins, PINS_A, NONE_Q),
    NAMED("clip", k_clip, CLIP_A, CLIP_Q),
    NAMED("turbWall", k_turbWall, TW_A, TW_Q),
    NAMED("turbSrc", k_turbSrc, TS_A, TS_Q),
    NAMED("turbBnd", k_turbBnd, TB_A, TB_Q),
    NAMED("omega", k_omega, OM_A, NONE_Q),
    NAMED("eddy", k_eddy, ED_A, ED_Q),
    NAMED("edgeIn", k_edgeIn, EI_A, EI_Q),
    NAMED("edges", k_edges, EV_A, EV_Q),
    NAMED("edgeEnd", k_edgeEnd, EE_A, EE_Q),
    NAMED("wallVisc", k_wallVisc, WV_A, WV_Q),
    NAMED("edgeFollow", k_edgeFollow, WU_A, WU_Q),
    NAMED("energySrc", k_energySrc, EN_A, EN_Q),
    NAMED("props", k_props, PR_A, PR_Q),
    NAMED("rates", k_rates, RA_A, RA_Q),
    NAMED("tracer", k_tracer, TR_A, TR_Q),
    NAMED("piso", k_piso, PI_A, NONE_Q),
    NAMED("faceVel", k_faceVel, UF_A, NONE_Q),
    {"copy", k_copy, "- d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*? d*?", "", ""},
};
#define STR_(x) #x
#define STR(x) STR_(x)
const KernelSet KSET = {STR(ISA), list, (int)(sizeof list / sizeof *list)};
