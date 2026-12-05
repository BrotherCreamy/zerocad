// SPDX-License-Identifier: Apache-2.0
//
// A C ABI over NVIDIA's SM_API — the whole surface the TypeScript side
// (src/solids/smlib.ts) calls, and nothing else is exported.
//
// Why a hand-written C layer and not embind: every call is numbers in and
// numbers out (handles, coordinates, indices), so a C ABI costs nothing to
// marshal and keeps embind's ~100 kB runtime and its type registry out of the
// wasm. A B-rep is held here behind an integer handle; the TS side never sees
// a pointer.
//
// The kernel knows nothing of ZeroCAD: no points, no names, no profile
// members. What it offers instead is a **tag** — one long per face, stored as
// an SMLib attribute (`SM_AI_USER_1`) — which the caller sets after a sweep
// and reads back after any later operation. Whether SMLib carries a tag
// through booleans and fillets (its attribute propagation, SmAttribute.h §5)
// is exactly what the spike measures.

#include <SmApiBrep.h>
#include <SmApiCurves.h>
#include <SmApiFillets.h>
#include <SmApiGeneral.h>
#include <SmApiQueries.h>
#include <SmApiIntersectors.h>
#include <SmApiSurfaces.h>
#include <SmExtent1d.h>
#include <SmApiTrimmedSurfaces.h>

#include <SmAssertArray.h>
#include <SmAttribute.h>
#include <SmBrep.h>
#include <SmCircle.h>
#include <SmCone.h>
#include <SmCylinder.h>
#include <SmEdge.h>
#include <SmEdgeuse.h>
#include <SmFaceuse.h>
#include <SmLoopuse.h>
#include <SmLoop.h>
#include <SmPointClass.h>
#include <SmSolutionArray.h>
#include <SmVertexuse.h>
#include <SmTol.h>
#include <SmFace.h>
#include <SmLine.h>
#include <SmPlane.h>
#include <SmAxis2Placement.h>
#include <SmExtent2d.h>
#include <SmPoly.h>
#include <SmSphere.h>
#include <SmTorus.h>
#include <SmVertex.h>

#include <emscripten/emscripten.h>
#include <malloc.h>

#include <cmath>
#include <unordered_map>
#include <vector>

#define API extern "C" EMSCRIPTEN_KEEPALIVE

namespace {

const ULONG TAG_ID = SM_AI_USER_1;

std::vector<SmBrep*> g_breps;          // handle -> brep (null once deleted)
std::vector<SmCurve*> g_profile;       // curves of the profile being built
std::vector<float> g_meshPos;          // last tessellation: xyz per vertex
std::vector<unsigned> g_meshTri;       // i0 i1 i2 face, per triangle
std::vector<float> g_edgePts;          // last boundary sampling: xyz per point
std::vector<unsigned> g_edgeRuns;      // edge index, point count, per edge
std::vector<double> g_topo;            // last topology export (sm_topology)

// SMLib's success is 1000 (SM_SUCCESS), not 0; the C ABI says 0.
int st(SmApiStatus s) { return s == SM_SUCCESS ? 0 : (int)s; }

int keep(SmBrep* b) {
  g_breps.push_back(b);
  return (int)g_breps.size() - 1;
}

SmBrep* get(int h) {
  return (h >= 0 && h < (int)g_breps.size()) ? g_breps[h] : nullptr;
}

void faces(SmBrep* b, SmTArray<SmFace*>& out) { b->GetFaces(out); }
void edges(SmBrep* b, SmTArray<SmEdge*>& out) { b->GetEdges(out); }

long tagOf(const SmAObject* o) {
  const SmAttribute* a = o->FindAttribute(TAG_ID);
  const SmLongAttribute* l = dynamic_cast<const SmLongAttribute*>(a);
  return l ? l->GetValue() : -1;
}

void setTag(SmAObject* o, long tag) {
  SmAttribute* old = o->FindAttribute(TAG_ID);
  if (old) o->RemoveAttribute(old);
  o->AddAttribute(new (*SmApiGetOrCreateContext()) SmLongAttribute(TAG_ID, tag, SM_AB_COPY));
}

// Surface kinds, for the STEP exporter's question "is this an analytic face".
// Most-derived first: a cylinder is a cone is a surface of revolution.
enum Kind { K_OTHER = 0, K_PLANE = 1, K_CYLINDER = 2, K_CONE = 3, K_SPHERE = 4, K_TORUS = 5,
            K_REVOLUTION = 6, K_BSPLINE = 7 };

// a, b: a cylinder's radius; a cone's radius at v = 0 and half-angle in
// degrees; a sphere's radius; a torus's major and minor radii; for a general
// surface of revolution, what its generating curve is (1 line, 2 circle,
// 3 rational B-spline — which can be an exact arc —, 4 other) and its degree.
int kindOf(const SmSurface* s, double& a, double& b) {
  a = b = 0;
  if (dynamic_cast<const SmPlane*>(s)) return K_PLANE;
  if (auto c = dynamic_cast<const SmCylinder*>(s)) { a = c->GetRadius(); return K_CYLINDER; }
  if (auto c = dynamic_cast<const SmCone*>(s)) {
    a = c->GetRadius(0);
    b = std::atan(c->GetRadius(1) - c->GetRadius(0)) * 180 / M_PI;
    return K_CONE;
  }
  if (auto c = dynamic_cast<const SmSphere*>(s)) { a = c->GetRadius(); return K_SPHERE; }
  if (auto c = dynamic_cast<const SmTorus*>(s)) { a = c->GetMajorRadius(); b = c->GetMinorRadius(); return K_TORUS; }
  if (auto r = dynamic_cast<const SmSurfOfRevolution*>(s)) {
    const SmBSplineCurve* g = r->GetGenCurve();
    a = !g ? 0 : dynamic_cast<const SmLine*>(g) ? 1 : dynamic_cast<const SmCircle*>(g) ? 2 : g->IsRational() ? 3 : 4;
    b = g ? g->GetDegree() : 0;
    return K_REVOLUTION;
  }
  if (dynamic_cast<const SmBSplineSurface*>(s)) return K_BSPLINE;
  return K_OTHER;
}

}  // namespace

API int sm_init() {
  SmApiCreateContext();
  return SmApiGetOrCreateContext() != nullptr;
}

// ---- profiles: curves in the local XY plane, z = 0 -------------------------

API void sm_profile_clear() {
  for (SmCurve* c : g_profile) delete c;
  g_profile.clear();
}

API int sm_profile_line(double x0, double y0, double x1, double y1) {
  SmLine* l = nullptr;
  SmApiStatus s = SmApiCreateLineSegment(SmPoint3d(x0, y0, 0), SmPoint3d(x1, y1, 0), l);
  if (s != SM_SUCCESS || !l) return -(int)s - 1;
  g_profile.push_back(l);
  return (int)g_profile.size() - 1;
}

// Counter-clockwise from a0 to a1, in degrees.
API int sm_profile_arc(double cx, double cy, double r, double a0, double a1) {
  SmBSplineCurve* c = nullptr;
  SmApiStatus s = SmApiCreateArc(SmPoint3d(cx, cy, 0), r, a0, a1, c);
  if (s != SM_SUCCESS || !c) return -(int)s - 1;
  g_profile.push_back(c);
  return (int)g_profile.size() - 1;
}

API int sm_profile_circle(double cx, double cy, double r) {
  SmCircle* c = nullptr;
  SmApiStatus s = SmApiCreateCircle(SmPoint3d(cx, cy, 0), r, c);
  if (s != SM_SUCCESS || !c) return -(int)s - 1;
  g_profile.push_back(c);
  return (int)g_profile.size() - 1;
}

// A curve exactly as a (rational) B-spline in the local XY plane: `points`
// control points as x, y, weight (Euclidean), `uniq` unique knots and their
// multiplicities (as doubles, end ones degree + 1). What an ellipse is handed
// over as — an exact rational quadratic — so the kernel sweeps the ellipse
// itself, not a polygon of it (docs/plans/sketch-shapes.md).
API int sm_profile_nurbs(int degree, int points, const double* xyw, int uniq, const double* knots, const double* mults) {
  SmTArray<SmPoint3d> pts;
  SmTArray<double> w;
  for (int i = 0; i < points; i++) {
    pts.Add(SmPoint3d(xyw[3 * i], xyw[3 * i + 1], 0));
    w.Add(xyw[3 * i + 2]);
  }
  SmTArray<double> ks;
  SmTArray<ULONG> ms;
  for (int i = 0; i < uniq; i++) {
    ks.Add(knots[i]);
    ms.Add((ULONG)mults[i]);
  }
  SmBSplineCurve* c = nullptr;
  SmApiStatus s = SmApiCreateCanonicalCurve(pts, ks, ms, &w, (ULONG)degree, SM_CF_UNSPECIFIED, c);
  if (s != SM_SUCCESS || !c) return -(int)s - 1;
  g_profile.push_back(c);
  return (int)g_profile.size() - 1;
}

static SmTArray<SmCurve*> profileArray() {
  SmTArray<SmCurve*> a;
  for (SmCurve* c : g_profile) a.Add(c);
  return a;
}

// ---- solids -----------------------------------------------------------------

// Extrude the profile along +z (dist may be negative). Handle, or -status-1.
API int sm_extrude(double dist) {
  SmTArray<SmCurve*> a = profileArray();
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiCreateLinearSweep(a, SmVector3d(0, 0, 1), dist, TRUE, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

API int sm_revolve(double px, double py, double pz, double ax, double ay, double az, double deg) {
  SmTArray<SmCurve*> a = profileArray();
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiCreateRotationalSweep(a, SmPoint3d(px, py, pz), SmVector3d(ax, ay, az), deg, TRUE, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

// Move a brep from the local frame to one with this origin and these axes.
API int sm_place(int h, double ox, double oy, double oz, double xx, double xy, double xz,
                 double yx, double yy, double yz) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmAxis2Placement p(ox, oy, oz, xx, xy, xz, yx, yy, yz);
  return st(SmApiTransform(b, p));
}

API int sm_copy(int h) {
  SmBrep* b = get(h);
  SmBrep* r = nullptr;
  if (!b || SmApiBrepCopy(b, r) != SM_SUCCESS || !r) return -1;
  return keep(r);
}

API void sm_delete(int h) {
  SmBrep* b = get(h);
  if (b) { delete b; g_breps[h] = nullptr; }
}

// op: 1 union, 2 intersection, 3 difference (SmBooleanOperationType).
// Consumes both operands on success (the result reuses h1). On failure the
// operands are left allocated but SMLib may have modified them.
API int sm_boolean(int h1, int h2, int op) {
  SmBrep* a = get(h1);
  SmBrep* b = get(h2);
  if (!a || !b) return -1;
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiBoolean(a, b, (SmBooleanOperationType)op, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  g_breps[h2] = nullptr;  // deleted by SMLib on success
  g_breps[h1] = r;
  return h1;
}

// xsect: 1 circular fillet, 0 linear (a chamfer). In place.
API int sm_fillet(int h, const int* idx, int n, double r, int xsect) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmEdge*> all, chosen;
  edges(b, all);
  for (int i = 0; i < n; i++) {
    if (idx[i] < 0 || idx[i] >= (int)all.GetSize()) return -2;
    chosen.Add(all[idx[i]]);
  }
  return st(SmApiFilletEdges(b, chosen, r, (ULONG)xsect, 1, 1.0));
}

// Hollow the solid to wall thickness `dist`, opening the listed faces. New handle.
API int sm_shell(int h, const int* idx, int n, double dist) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> all;
  faces(b, all);
  SmTArray<const SmFace*> open;
  for (int i = 0; i < n; i++) {
    if (idx[i] < 0 || idx[i] >= (int)all.GetSize()) return -2;
    open.Add(all[idx[i]]);
  }
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiShellBrepFull(b, dist, TRUE, TRUE, FALSE, open, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

namespace {

// An edge's curve, copied and cut to the part of it the edge uses.
SmBSplineCurve* edgeCurve(SmEdge* e) {
  const SmCurve* c = e->GetCurve();
  if (!c) return nullptr;
  SmCurve* cp = nullptr;
  if (c->Copy(*SmApiGetOrCreateContext(), cp) != SM_SUCCESS || !cp) return nullptr;
  SmBSplineCurve* b = dynamic_cast<SmBSplineCurve*>(cp);
  if (!b) { delete cp; return nullptr; }
  double lo = 0, hi = 0;
  if (SmApiEdgeParameterRange(e, lo, hi) == SM_SUCCESS) {
    SmExtent1d iv(lo, hi);
    b->Trim(iv);
  }
  return b;
}

SmPoint3d at(const SmBSplineCurve* c, double t) {
  SmVector3d pd[3];
  c->Evaluate(t, 0, true, pd);
  return SmPoint3d(pd[0].x, pd[0].y, pd[0].z);
}

double dist3(const SmPoint3d& a, const SmPoint3d& b) {
  return std::sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y) + (a.z - b.z) * (a.z - b.z));
}

SmPoint3d edgeMid(SmEdge* e) {
  double lo = 0, hi = 0;
  SmApiEdgeParameterRange(e, lo, hi);
  SmVector3d pd[3];
  e->GetCurve()->Evaluate(0.5 * (lo + hi), 0, true, pd);
  return SmPoint3d(pd[0].x, pd[0].y, pd[0].z);
}

}  // namespace

// ---- sheets: surfaces as the kernel's sheet bodies (docs/plans/surfaces.md) --
//
// A sheet is an SmBrep like a solid, with lamina edges (one face) where a
// solid has none. Everything below takes and returns handles as the solids'
// calls do; a handle may hold a sheet or a solid, and `sm_is_manifold` /
// `sm_is_sheet` say which.
//
// What SMLib gives for sheets, measured (test/surfaces.test.ts): sweeps with
// no caps, a trim by a projected curve (SmApiProjectAndTrim), the crossing of
// two sheets (SmApiIntersectBreps), knitting (MergeBrep + SmApiStitchAdvanced),
// closing a closed knit into a solid (SmApiStitchIntoSolid), offset
// (SmApiOffsetBrepFull), the edge fillet and chamfer on a sheet's shared edge
// (SmApiFilletEdges, as on a solid), and an untrimmed face-face blend
// (SmApiSurfaceSurfaceFillet). What it does not: extending a trimmed face at
// an edge, and a thickened sheet (below).

// The profile's curves swept along +z with no caps: a sheet, open or closed.
API int sm_sheet_extrude(double dist) {
  SmTArray<SmCurve*> a = profileArray();
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiCreateLinearSweep(a, SmVector3d(0, 0, 1), dist, FALSE, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

API int sm_sheet_revolve(double px, double py, double pz, double ax, double ay, double az, double deg) {
  SmTArray<SmCurve*> a = profileArray();
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiCreateRotationalSweep(a, SmPoint3d(px, py, pz), SmVector3d(ax, ay, az), deg, FALSE, r);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

// Move the profile's curves from the local frame to this one — so a curve can
// be handed to a trim in the world's coordinates, where the sheet is.
API int sm_profile_place(double ox, double oy, double oz, double xx, double xy, double xz,
                         double yx, double yy, double yz) {
  SmAxis2Placement p(ox, oy, oz, xx, xy, xz, yx, yy, yz);
  for (SmCurve* c : g_profile) {
    SmApiStatus s = SmApiTransform(c, p);
    if (s != SM_SUCCESS) return (int)s;
  }
  return 0;
}

// Trim a sheet by profile curve i projected along (dx, dy, dz), keeping the
// side the reference point projects onto. In place.
API int sm_trim_curve(int h, int i, double dx, double dy, double dz, double rx, double ry, double rz) {
  SmBrep* b = get(h);
  if (!b || i < 0 || i >= (int)g_profile.size()) return -1;
  SmBSplineCurve* c = dynamic_cast<SmBSplineCurve*>(g_profile[i]);
  if (!c) return -2;
  return st(SmApiProjectAndTrim(b, c, SmVector3d(dx, dy, dz), SmPoint3d(rx, ry, rz)));
}

// The normal of the face of h nearest a point, at the nearest place on it
// (the surface's own, not the face's side): what a trim by another sheet
// projects its crossing along. False where h has no face near.
static bool normalAt(SmBrep* b, const SmPoint3d& p, SmVector3d& n) {
  SmTArray<SmFace*> f;
  faces(b, f);
  SmFace* best = nullptr;
  double bestD = 1e300;
  for (ULONG i = 0; i < f.GetSize(); i++) {
    SmPoint3d q;
    double d = 0;
    if (SmApiFaceClosestPoint(f[i], p, q, d) == SM_SUCCESS && d < bestD) { bestD = d; best = f[i]; }
  }
  if (!best) return false;
  SmPoint3d q;
  SmTArray<SmPoint2d> uvs;
  double d = 0;
  if (SmApiSurfaceClosestPoint(best->GetSurface(), p, q, uvs, d) != SM_SUCCESS || uvs.GetSize() == 0) return false;
  SmVector3d out;
  if (SmApiEvaluateSurfaceNormal(best->GetSurface(), SmVector2d(uvs[0].x, uvs[0].y), out) != SM_SUCCESS) return false;
  n = out;
  return true;
}

API int sm_normal_at(int h, double x, double y, double z, double* out) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmVector3d n;
  if (!normalAt(b, SmPoint3d(x, y, z), n)) return -2;
  out[0] = n.x; out[1] = n.y; out[2] = n.z;
  return 0;
}

// Trim sheet h where sheet `by` crosses it: their intersection curves, each
// projected onto h — along (dx, dy, dz), or, given (0, 0, 0), along h's own
// normal where the curve's middle is, so a curve already on h lands where it
// is — keeping the side the reference point is on. In place; `by` is left as
// it was. The number of curves trimmed by, or a negative status (-2: the two
// do not cross).
API int sm_trim_brep(int h, int by, double dx, double dy, double dz, double rx, double ry, double rz) {
  SmBrep* b = get(h);
  SmBrep* t = get(by);
  if (!b || !t) return -1;
  SmTArray<SmCurve*> cs;
  SmApiStatus s = SmApiIntersectBreps(b, t, cs, nullptr);
  if (s != SM_SUCCESS) return -(int)s - 1;
  if (cs.GetSize() == 0) return -2;
  int n = 0;
  int bad = 0;
  for (ULONG i = 0; i < cs.GetSize(); i++) {
    SmBSplineCurve* c = dynamic_cast<SmBSplineCurve*>(cs[i]);
    SmVector3d dir(dx, dy, dz);
    if (c && dx == 0 && dy == 0 && dz == 0) {
      SmExtent1d iv = c->GetNaturalInterval();
      if (!normalAt(b, at(c, 0.5 * (iv.GetMin() + iv.GetMax())), dir)) { bad++; continue; }
    }
    if (c && SmApiProjectAndTrim(b, c, dir, SmPoint3d(rx, ry, rz)) == SM_SUCCESS) n++;
    else bad++;
  }
  for (ULONG i = 0; i < cs.GetSize(); i++) delete cs[i];
  return n > 0 ? n : -3 - bad;
}

// Knit sheet h2 into h: the two copied into one brep, then every pair of
// lamina edges within `tol` stitched into one edge. h2 is spent. out: edges
// stitched, lamina edges left, largest vertex gap, largest edge gap.
API int sm_knit(int h, int h2, double tol, double* out) {
  SmBrep* a = get(h);
  SmBrep* b = get(h2);
  if (!a || !b || a == b) return -1;
  SmStatus ms = a->MergeBrep(*b);
  if (ms != SM_SUCCESS) return -(int)ms - 1;
  delete b;
  g_breps[h2] = nullptr;
  ULONG stitched = 0, lamina = 0;
  double vg = 0, eg = 0;
  SmApiStatus s = SmApiStitchAdvanced(a, tol, FALSE, TRUE, FALSE, FALSE, stitched, lamina, vg, eg);
  out[0] = (double)stitched; out[1] = (double)lamina; out[2] = vg; out[3] = eg;
  return st(s);
}

// Stitch a closed sheet into a solid, in place: 1 when it closed into one.
API int sm_solidify(int h) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmBoolean solid = FALSE;
  ULONG n = 0;
  double vg = 0, eg = 0;
  SmApiStatus s = SmApiStitchIntoSolid(b, solid, n, vg, eg);
  if (s != SM_SUCCESS) return -(int)s - 1;
  return solid ? 1 : 0;
}

// A sheet offset by `dist` along its normals. New handle; h left as it was.
API int sm_offset(int h, double dist) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmBrep* c = nullptr;
  if (SmApiBrepCopy(b, c) != SM_SUCCESS || !c) return -2;
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiOffsetBrepFull(c, dist, TRUE, FALSE, r);
  if (r != c) delete c;
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

// Face i of h on its own, as a sheet: a copy with every other face deleted.
// New handle. What a solid's face used as a surface is, and what a planar
// surface is made by — the cap of a one-unit extrude of the region, taken on
// its own: SmApiCreatePlanarFaces's faces took the module down ("table index
// is out of bounds") in every trim and every second knit tried, where a
// sweep's cap trims and knits as any sheet does.
API int sm_extract_face(int h, int i) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f0;
  faces(b, f0);
  if (i < 0 || i >= (int)f0.GetSize()) return -2;
  SmBrep* c = nullptr;
  if (SmApiBrepCopy(b, c) != SM_SUCCESS || !c) return -3;
  SmTArray<SmFace*> f;
  faces(c, f);
  // DeleteFace refuses a brep not in edit mode (SmBrep::m_bEditingEnabled,
  // which SmBrep.h says callers set for the edit's length).
  SmBoolean was = c->m_bEditingEnabled;
  c->m_bEditingEnabled = TRUE;
  for (ULONG k = 0; k < f.GetSize(); k++) {
    if ((int)k == i) continue;
    if (c->DeleteFace(f[k], TRUE) != SM_SUCCESS) { delete c; return -4; }
  }
  c->m_bEditingEnabled = was;
  return keep(c);
}


// The kernel's face–face blend between face f1 of h1 and face f2 of h2
// (their whole surfaces, untrimmed): a new sheet of fillet faces, or a
// negative status. xsect 0 linear (a chamfer), 2 circular.
API int sm_face_blend(int h1, int f1, int h2, int f2, double r1, double r2, int xsect) {
  SmBrep* a = get(h1);
  SmBrep* b = get(h2);
  if (!a || !b) return -1;
  SmTArray<SmFace*> fa, fb;
  faces(a, fa);
  faces(b, fb);
  if (f1 < 0 || f1 >= (int)fa.GetSize() || f2 < 0 || f2 >= (int)fb.GetSize()) return -2;
  SmBrep* r = nullptr;
  SmApiStatus s = SmApiSurfaceSurfaceFillet(fa[f1]->GetSurface(), fb[f2]->GetSurface(), r1, r2, 1e-3, r,
                                            (ULONG)xsect, FALSE, FALSE);
  if (s != SM_SUCCESS || !r) return -(int)s - 1;
  return keep(r);
}

API int sm_tag_edge(int h, int i, int tag) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmEdge*> e;
  edges(b, e);
  if (i < 0 || i >= (int)e.GetSize()) return -2;
  setTag(e[i], tag);
  return 0;
}


// A solid from a sheet, made of what SMLib does do reliably for a sheet: the
// sheet, its offset by `dist`, and between each lamina edge and its offset a
// ruled wall — stitched, then closed into a solid. (SmApiShellBrepFull's own
// bCreateOffsetSolid returned no solid for a sheet in every case tried: a
// planar sheet refused, a cylindrical one came back as two coincident faces.)
// New handle, or a negative status: -10 the offset, -11 a wall, -12 not closed.
API int sm_thicken(int h, double dist) {
  SmBrep* b = get(h);
  if (!b) return -1;
  const SmContext* cx = SmApiGetOrCreateContext();
  SmBrep* c = nullptr;
  if (SmApiBrepCopy(b, c) != SM_SUCCESS || !c) return -2;
  SmBrep* off = nullptr;
  SmApiStatus os = SmApiOffsetBrepFull(c, dist, TRUE, FALSE, off);
  if (off != c) delete c;
  if (os != SM_SUCCESS || !off) return -10;
  SmBrep* out = nullptr;
  if (SmApiBrepCopy(b, out) != SM_SUCCESS || !out) { delete off; return -3; }
  SmTArray<SmEdge*> e0, e1;
  edges(b, e0);
  edges(off, e1);
  std::vector<SmEdge*> lam;
  for (ULONG i = 0; i < e1.GetSize(); i++) if (e1[i]->IsLamina()) lam.push_back(e1[i]);
  int walls = 0;
  for (ULONG i = 0; i < e0.GetSize(); i++) {
    if (!e0[i]->IsLamina()) continue;
    // Its offset: the lamina edge of the offset sheet whose midpoint is nearest |dist| away.
    SmPoint3d m = edgeMid(e0[i]);
    SmEdge* best = nullptr;
    double bestD = 1e300;
    for (SmEdge* e : lam) {
      double d = std::fabs(dist3(edgeMid(e), m) - std::fabs(dist));
      if (d < bestD) { bestD = d; best = e; }
    }
    if (!best) { delete off; delete out; return -11; }
    SmBSplineCurve* c1 = edgeCurve(e0[i]);
    SmBSplineCurve* c2 = edgeCurve(best);
    if (!c1 || !c2) { delete c1; delete c2; delete off; delete out; return -11; }
    SmExtent1d i1 = c1->GetNaturalInterval(), i2 = c2->GetNaturalInterval();
    // Ruled between ends that correspond: run the second the first's way.
    if (dist3(at(c1, i1.GetMin()), at(c2, i2.GetMin())) > dist3(at(c1, i1.GetMin()), at(c2, i2.GetMax()))) {
      SmExtent1d nv;
      c2->ReverseParameterization(i2, nv);
    }
    SmSurface* srf = nullptr;
    SmApiStatus rs = SmApiCreateRuledSurface(c1, c2, srf);
    delete c1;
    delete c2;
    if (rs != SM_SUCCESS || !srf) { delete off; delete out; return -11; }
    SmBrep* wall = new (*cx) SmBrep();
    SmFace* f = nullptr;
    if (wall->CreateFaceFromSurface(srf, srf->GetNaturalUVDomain(), f) != SM_SUCCESS || !f) {
      delete wall; delete off; delete out; return -11;
    }
    out->MergeBrep(*wall);
    delete wall;
    walls++;
  }
  out->MergeBrep(*off);
  delete off;
  ULONG stitched = 0, lamina = 0;
  double vg = 0, eg = 0;
  SmApiStitchAdvanced(out, 1e-4 * std::max(1.0, std::fabs(dist)), FALSE, TRUE, FALSE, FALSE, stitched, lamina, vg, eg);
  SmBoolean solid = FALSE;
  ULONG n = 0;
  SmApiStitchIntoSolid(out, solid, n, vg, eg);
  if (!out->IsManifoldSolid()) { delete out; return -12; }
  return keep(out);
}

// Points along the curves where sheets h and `by` cross, for a caller to
// choose a side by: up to cap / 3 of them, xyz; the count, or a negative status.
API int sm_intersect_points(int h, int by, double* out, int cap) {
  SmBrep* b = get(h);
  SmBrep* t = get(by);
  if (!b || !t) return -1;
  SmTArray<SmCurve*> cs;
  SmApiStatus s = SmApiIntersectBreps(b, t, cs, nullptr);
  if (s != SM_SUCCESS) return -(int)s - 1;
  int n = 0;
  for (ULONG i = 0; i < cs.GetSize(); i++) {
    const SmBSplineCurve* c = dynamic_cast<const SmBSplineCurve*>(cs[i]);
    if (c) {
      SmExtent1d iv = c->GetNaturalInterval();
      for (int k = 0; k <= 8 && (n + 1) * 3 <= cap; k++) {
        SmPoint3d p = at(c, iv.GetMin() + (iv.GetMax() - iv.GetMin()) * k / 8.0);
        out[n * 3] = p.x; out[n * 3 + 1] = p.y; out[n * 3 + 2] = p.z;
        n++;
      }
    }
    delete cs[i];
  }
  return n;
}

API int sm_is_sheet(int h) {
  SmBrep* b = get(h);
  return b ? (b->IsSheet() ? 1 : 0) : -1;
}

// ---- queries ----------------------------------------------------------------

// The volume, asked to a part in a billion, and failing that to looser
// accuracies: measured, a valid full revolve of a 10 x 20 rectangle at
// radius 30 has no volume at 1e-9 (SMLib's integration gives up) and the
// right one at 1e-7. NaN only when every accuracy fails.
API double sm_volume(int h) {
  SmBrep* b = get(h);
  if (!b) return NAN;
  for (double acc : {1e-9, 1e-7, 1e-5}) {
    double v = NAN;
    if (SmApiBrepComputeVolume(b, acc, v) == SM_SUCCESS && std::isfinite(v)) return v;
  }
  return NAN;
}

API int sm_bbox(int h, double* out) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmPoint3d lo, hi;
  SmApiStatus s = SmApiBrepBoundingBox(b, TRUE, lo, hi);
  out[0] = lo.x; out[1] = lo.y; out[2] = lo.z;
  out[3] = hi.x; out[4] = hi.y; out[5] = hi.z;
  return st(s);
}

// Area, volume and the centre of volume in one pass
// (SmApiBrepComputeMassProperties, unit density): 5 doubles out — area,
// volume, centroid xyz. The oracle of parts (test/oracle.test.ts) asks it: a
// hole in the wrong place has the right volume and the wrong centroid. The
// same accuracy ladder as sm_volume, for the same reason; a closed manifold
// solid only, which is what the API accepts — a sheet answers -2.
API int sm_mass(int h, double* out) {
  SmBrep* b = get(h);
  if (!b) return -1;
  for (double acc : {1e-9, 1e-7, 1e-5}) {
    double area = NAN, vol = NAN, mass = NAN;
    SmPoint3d c;
    SmVector3d moments, products;
    SmApiStatus s = SmApiBrepComputeMassProperties(b, acc, 1.0, SmPoint3d(0, 0, 0), area, vol, mass, c, moments, products);
    if (s == SM_SUCCESS && std::isfinite(vol) && std::isfinite(c.x) && std::isfinite(c.y) && std::isfinite(c.z)) {
      out[0] = area; out[1] = vol; out[2] = c.x; out[3] = c.y; out[4] = c.z;
      return 0;
    }
  }
  return -2;
}

API int sm_is_manifold(int h) {
  SmBrep* b = get(h);
  SmBoolean m = FALSE;
  if (!b || SmApiBrepIsManifoldSolid(b, m) != SM_SUCCESS) return -1;
  return m ? 1 : 0;
}

// The kernel's own consistency checks (what upstream's _smlib_dev.assert_valid
// runs). Number of failed reports; 0 is valid.
API int sm_check(int h) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmAssertArray failures;
  SmBoolean ok = b->AssertValid(&failures, SM_LEVEL_2, SM_WALK, nullptr);
  int failed = 0;
  for (ULONG i = 0; i < failures.GetSize(); i++) {
    const SmAssertReport* r = failures.GetAt(i);
    if (r && !r->m_bOK) failed++;
  }
  return ok ? failed : (failed ? failed : 1);
}

// kind: 0 faces, 1 edges, 2 vertices
API int sm_count(int h, int kind) {
  SmBrep* b = get(h);
  if (!b) return -1;
  if (kind == 0) { SmTArray<SmFace*> f; faces(b, f); return (int)f.GetSize(); }
  if (kind == 1) { SmTArray<SmEdge*> e; edges(b, e); return (int)e.GetSize(); }
  SmTArray<SmVertex*> v; b->GetVertices(v); return (int)v.GetSize();
}

// Per face, 8 doubles: kind, tag, internal point xyz, param a, param b, area.
API int sm_faces(int h, double* out, int cap) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  int n = (int)f.GetSize();
  for (int i = 0; i < n && (i + 1) * 8 <= cap; i++) {
    double* o = out + i * 8;
    double a, c;
    o[0] = kindOf(f[i]->GetSurface(), a, c);
    o[1] = (double)tagOf(f[i]);
    SmPoint3d p(NAN, NAN, NAN);
    SmApiFaceInternalPoint(f[i], p);
    o[2] = p.x; o[3] = p.y; o[4] = p.z;
    o[5] = a; o[6] = c;
    double area = NAN;
    SmApiFaceComputeArea(f[i], 1e-6, area);
    o[7] = area;
  }
  return n;
}

// Distance from a point to face i (trimmed), or NaN.
API double sm_face_distance(int h, int i, double x, double y, double z) {
  SmBrep* b = get(h);
  if (!b) return NAN;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return NAN;
  SmPoint3d q;
  double d = NAN;
  if (SmApiFaceClosestPoint(f[i], SmPoint3d(x, y, z), q, d) != SM_SUCCESS) return NAN;
  return d;
}

API int sm_tag_face(int h, int i, int tag) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return -2;
  setTag(f[i], tag);
  return 0;
}

// Per edge, 13 doubles: face index 0, face index 1 (-1 if none), start xyz,
// end xyz, mid xyz, tag, and 1 for a lamina edge (a sheet's boundary: one
// face, and no seam) else 0.
API int sm_edges(int h, double* out, int cap) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  SmTArray<SmEdge*> e;
  edges(b, e);
  int n = (int)e.GetSize();
  for (int i = 0; i < n && (i + 1) * 13 <= cap; i++) {
    double* o = out + i * 13;
    SmTArray<SmFace*> ef;
    e[i]->GetFaces(ef);
    for (int k = 0; k < 2; k++) {
      o[k] = -1;
      if (k < (int)ef.GetSize())
        for (ULONG j = 0; j < f.GetSize(); j++)
          if (f[j] == ef[k]) { o[k] = (double)j; break; }
    }
    SmVertex *v0 = nullptr, *v1 = nullptr;
    e[i]->GetVertices(v0, v1);
    SmPoint3d s = v0 ? v0->GetPoint() : SmPoint3d(NAN, NAN, NAN);
    SmPoint3d t = v1 ? v1->GetPoint() : SmPoint3d(NAN, NAN, NAN);
    o[2] = s.x; o[3] = s.y; o[4] = s.z;
    o[5] = t.x; o[6] = t.y; o[7] = t.z;
    double lo = 0, hi = 0;
    SmVector3d m(NAN, NAN, NAN);
    if (e[i]->GetCurve() && SmApiEdgeParameterRange(e[i], lo, hi) == SM_SUCCESS) {
      SmVector3d pd[3];
      if (e[i]->GetCurve()->Evaluate(0.5 * (lo + hi), 0, true, pd) == SM_SUCCESS) m = pd[0];
    }
    o[8] = m.x; o[9] = m.y; o[10] = m.z;
    o[11] = (double)tagOf(e[i]);
    o[12] = e[i]->IsLamina() ? 1 : 0;
  }
  return n;
}

// Exact geometry of a face's surface, for STEP: degree u, degree v, control
// point counts u and v, rational flag, then ucount*vcount control points as
// x y z w. Returns the number of doubles written, or the number needed.
API int sm_face_nurbs(int h, int i, double* out, int cap) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return -2;
  const SmBSplineSurface* s = dynamic_cast<const SmBSplineSurface*>(f[i]->GetSurface());
  if (!s) return -3;
  ULONG nu = 0, nv = 0;
  SmTArray<SmPoint3d> cps;
  SmTArray<double> w;
  if (s->GetControlPointNet(nu, nv, cps, w) != SM_SUCCESS) return -4;
  int need = 5 + (int)(nu * nv) * 4;
  if (need > cap) return need;
  out[0] = s->GetDegree(SM_SP_U); out[1] = s->GetDegree(SM_SP_V);
  out[2] = nu; out[3] = nv; out[4] = w.GetSize() ? 1 : 0;
  for (ULONG k = 0; k < nu * nv; k++) {
    out[5 + k * 4] = cps[k].x; out[6 + k * 4] = cps[k].y; out[7 + k * 4] = cps[k].z;
    out[8 + k * 4] = w.GetSize() ? w[k] : 1.0;
  }
  return need;
}

// ---- tessellation -----------------------------------------------------------

// Triangulate; each triangle carries the index of the B-rep face it lies on.
// Returns the triangle count, or a negative status.
API int sm_tessellate(int h, double chord, double angleDeg) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  SmTessellationParams p;
  p.dChordHeightTol = chord;
  p.dCurveAngleTolDeg = angleDeg;
  p.dSurfaceAngleTolDeg = angleDeg;
  SmPolyBrep* poly = nullptr;
  SmApiStatus s = SmApiTessellate(b, poly, p);
  if (s != SM_SUCCESS || !poly) return -(int)s - 1;
  g_meshPos.clear();
  g_meshTri.clear();
  SmTArray<SmPolyVertex*> pv;
  SmTArray<SmPolyFace*> pf;
  poly->GetPolyVertices(pv);
  poly->GetPolyFaces(pf);
  std::unordered_map<SmPolyVertex*, unsigned> index;
  for (ULONG i = 0; i < pv.GetSize(); i++) {
    index[pv[i]] = (unsigned)i;
    SmPoint3d q = pv[i]->GetPoint();
    g_meshPos.push_back((float)q.x); g_meshPos.push_back((float)q.y); g_meshPos.push_back((float)q.z);
  }
  std::unordered_map<SmFace*, unsigned> faceIndex;
  for (ULONG i = 0; i < f.GetSize(); i++) faceIndex[f[i]] = (unsigned)i;
  for (ULONG i = 0; i < pf.GetSize(); i++) {
    SmPolyLoop* loop = pf[i]->GetOuterPolyLoop();
    if (!loop) continue;
    SmTArray<SmPolyEdge*> pe;
    loop->GetPolyEdges(pe);
    auto it = faceIndex.find(pf[i]->GetOriginalFace());
    unsigned fi = it == faceIndex.end() ? 0xffffffffu : it->second;
    // A poly face is a convex polygon from the tessellator; fan it.
    for (ULONG k = 1; k + 1 < pe.GetSize(); k++) {
      g_meshTri.push_back(index[pe[0]->GetStartPolyVertex()]);
      g_meshTri.push_back(index[pe[k]->GetStartPolyVertex()]);
      g_meshTri.push_back(index[pe[k + 1]->GetStartPolyVertex()]);
      g_meshTri.push_back(fi);
    }
  }
  delete poly;
  return (int)(g_meshTri.size() / 4);
}

API const float* sm_mesh_positions() { return g_meshPos.data(); }
API int sm_mesh_vertex_count() { return (int)(g_meshPos.size() / 3); }
API const unsigned* sm_mesh_triangles() { return g_meshTri.data(); }

// Sample every edge as a polyline, for drawing and picking edges by id.
// Returns the number of edges sampled.
API int sm_edge_polylines(int h, double angleDeg) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmEdge*> all;
  edges(b, all);
  std::unordered_map<SmEdge*, unsigned> edgeIndex;
  for (ULONG i = 0; i < all.GetSize(); i++) edgeIndex[all[i]] = (unsigned)i;
  SmTArray<SmPoint3d> pts;
  SmTArray<ULONG> counts;
  SmTArray<SmEdge*> es;
  SmApiStatus s = SmApiTessellateBoundaries(b, angleDeg, pts, counts, es);
  if (s != SM_SUCCESS) return -(int)s - 1;
  g_edgePts.clear();
  g_edgeRuns.clear();
  for (ULONG i = 0; i < pts.GetSize(); i++) {
    g_edgePts.push_back((float)pts[i].x); g_edgePts.push_back((float)pts[i].y); g_edgePts.push_back((float)pts[i].z);
  }
  for (ULONG i = 0; i < counts.GetSize(); i++) {
    auto it = i < es.GetSize() ? edgeIndex.find(es[i]) : edgeIndex.end();
    g_edgeRuns.push_back(it == edgeIndex.end() ? 0xffffffffu : it->second);
    g_edgeRuns.push_back((unsigned)counts[i]);
  }
  return (int)counts.GetSize();
}

API const float* sm_edge_points() { return g_edgePts.data(); }
API const unsigned* sm_edge_runs() { return g_edgeRuns.data(); }


// ---- exact topology, for STEP ---------------------------------------------
//
// Every SMLib curve and surface is a B-spline (SmLine, SmCircle, SmPlane,
// SmCylinder, … all derive from SmBSplineCurve or SmBSplineSurface), so one
// NURBS spelling carries every one of them exactly; the kind code says which
// analytic thing it also is, for a writer that would rather say "circle".
// The TypeScript side (src/solids/smlib.ts, `topology`) reads it in order.

namespace {

void putNurbsCurve(const SmCurve* c) {
  const SmBSplineCurve* b = dynamic_cast<const SmBSplineCurve*>(c);
  // 1 line, 2 circle, 3 any other B-spline, 0 not a B-spline (nothing follows).
  int kind = !b ? 0 : dynamic_cast<const SmLine*>(c) ? 1 : dynamic_cast<const SmCircle*>(c) ? 2 : 3;
  g_topo.push_back(kind);
  if (!b) return;
  SmTArray<double> knots;
  SmTArray<ULONG> mult;
  b->GetKnots(knots, &mult);
  SmTArray<SmPoint3d> cps;
  SmTArray<double> w;
  b->GetControlPolygon(cps, w);
  g_topo.push_back((double)b->GetDegree());
  g_topo.push_back((double)knots.GetSize());
  for (ULONG i = 0; i < knots.GetSize(); i++) g_topo.push_back(knots[i]);
  for (ULONG i = 0; i < knots.GetSize(); i++) g_topo.push_back((double)(i < mult.GetSize() ? mult[i] : 1));
  g_topo.push_back((double)cps.GetSize());
  g_topo.push_back(w.GetSize() ? 1 : 0);
  for (ULONG i = 0; i < cps.GetSize(); i++) {
    g_topo.push_back(cps[i].x); g_topo.push_back(cps[i].y); g_topo.push_back(cps[i].z);
    g_topo.push_back(w.GetSize() ? w[i] : 1.0);
  }
}

void putKnots(const SmBSplineSurface* s, SmSurfParamType dir) {
  SmTArray<double> knots;
  SmTArray<ULONG> mult;
  s->GetKnots(dir, knots, &mult);
  g_topo.push_back((double)knots.GetSize());
  for (ULONG i = 0; i < knots.GetSize(); i++) g_topo.push_back(knots[i]);
  for (ULONG i = 0; i < knots.GetSize(); i++) g_topo.push_back((double)(i < mult.GetSize() ? mult[i] : 1));
}

void putNurbsSurface(const SmSurface* srf) {
  const SmBSplineSurface* s = dynamic_cast<const SmBSplineSurface*>(srf);
  if (!s) { g_topo.push_back(0); return; }
  ULONG nu = 0, nv = 0;
  SmTArray<SmPoint3d> cps;
  SmTArray<double> w;
  if (s->GetControlPointNet(nu, nv, cps, w) != SM_SUCCESS) { g_topo.push_back(0); return; }
  g_topo.push_back(1);
  g_topo.push_back((double)s->GetDegree(SM_SP_U));
  g_topo.push_back((double)s->GetDegree(SM_SP_V));
  putKnots(s, SM_SP_U);
  putKnots(s, SM_SP_V);
  g_topo.push_back((double)nu);
  g_topo.push_back((double)nv);
  g_topo.push_back(w.GetSize() ? 1 : 0);
  // SMLib's net, in its own order (u slowest: index = iu * nv + iv).
  for (ULONG k = 0; k < nu * nv; k++) {
    g_topo.push_back(cps[k].x); g_topo.push_back(cps[k].y); g_topo.push_back(cps[k].z);
    g_topo.push_back(w.GetSize() ? w[k] : 1.0);
  }
}

}  // namespace

// The whole B-rep as numbers: vertices, edges (two vertex indices, the
// parameter range used, the curve), faces (tag, surface kind, the surface,
// then loops of edge uses from the face's primary faceuse — the one whose
// normal is the surface's — each use an edge index and whether it runs the
// edge's own way). Returns the number of doubles; read with sm_topology_data.
API int sm_topology(int h) {
  SmBrep* b = get(h);
  if (!b) return -1;
  g_topo.clear();
  SmTArray<SmVertex*> vs;
  b->GetVertices(vs);
  SmTArray<SmEdge*> es;
  edges(b, es);
  SmTArray<SmFace*> fs;
  faces(b, fs);
  std::unordered_map<const SmVertex*, int> vi;
  std::unordered_map<const SmEdge*, int> ei;
  for (ULONG i = 0; i < vs.GetSize(); i++) vi[vs[i]] = (int)i;
  for (ULONG i = 0; i < es.GetSize(); i++) ei[es[i]] = (int)i;
  g_topo.push_back((double)vs.GetSize());
  g_topo.push_back((double)es.GetSize());
  g_topo.push_back((double)fs.GetSize());
  for (ULONG i = 0; i < vs.GetSize(); i++) {
    SmPoint3d p = vs[i]->GetPoint();
    g_topo.push_back(p.x); g_topo.push_back(p.y); g_topo.push_back(p.z);
  }
  for (ULONG i = 0; i < es.GetSize(); i++) {
    SmVertex *v0 = nullptr, *v1 = nullptr;
    es[i]->GetVertices(v0, v1);
    g_topo.push_back(v0 && vi.count(v0) ? vi[v0] : -1);
    g_topo.push_back(v1 && vi.count(v1) ? vi[v1] : -1);
    double lo = 0, hi = 0;
    SmApiEdgeParameterRange(es[i], lo, hi);
    g_topo.push_back(lo); g_topo.push_back(hi);
    putNurbsCurve(es[i]->GetCurve());
  }
  for (ULONG i = 0; i < fs.GetSize(); i++) {
    g_topo.push_back((double)tagOf(fs[i]));
    double a, c;
    g_topo.push_back(kindOf(fs[i]->GetSurface(), a, c));
    putNurbsSurface(fs[i]->GetSurface());
    SmFaceuse *fu = nullptr, *fu2 = nullptr;
    fs[i]->GetFaceuses(fu, fu2);
    SmTArray<SmLoopuse*> lus;
    if (fu) fu->GetLoopuses(lus);
    g_topo.push_back((double)lus.GetSize());
    for (ULONG k = 0; k < lus.GetSize(); k++) {
      SmTArray<SmEdgeuse*> eus;
      lus[k]->GetEdgeuses(eus);
      g_topo.push_back((double)eus.GetSize());
      for (ULONG j = 0; j < eus.GetSize(); j++) {
        const SmEdge* e = eus[j]->GetEdge();
        g_topo.push_back(e && ei.count(e) ? ei[e] : -1);
        g_topo.push_back(eus[j]->GetOrientation() == SM_OT_SAME ? 1 : 0);
      }
    }
  }
  return (int)g_topo.size();
}

API const double* sm_topology_data() { return g_topo.data(); }

// ---- the plane: a drawing's cells as the kernel's faces -------------------
// (docs/plans/kernel-answers-the-plane.md)
//
// The drawing's curves lie in the local XY plane, as a profile's do. A plane
// starts as one square face wide enough to hold the whole drawing; each piece
// of a curve between two vertices is then added as an edge with the kernel's
// own Euler operator (SmBrep::MakeEdgeInFace), which finds the sector the
// piece leaves each vertex by, splits the face it crosses and keeps every
// loop. A piece's face is the one around its first vertex that the kernel
// says the piece runs into (SmFace::FindVertexSector); a vertex not yet made
// is made there, a lone vertex loop in that face. When every piece is in,
// the bounded faces are the cells of the drawing; the square's own face is
// the outside and is not one. Nothing here is classified by hand: no
// angular order, no winding, no area.

namespace {

struct Plane {
  SmBrep* brep = nullptr;
  std::vector<SmVertex*> verts;   // by the caller's vertex id
  std::vector<SmVertex*> corners; // the square's own
};

std::vector<Plane*> g_planes;
std::vector<double> g_planeOut;

Plane* plane(int h) { return (h >= 0 && h < (int)g_planes.size()) ? g_planes[h] : nullptr; }

SmVertex* vertexOf(Plane* p, int v) { return v >= 0 && v < (int)p->verts.size() ? p->verts[v] : nullptr; }

// The face around `v` that the curve runs into leaving `v` at parameter `t`
// towards `tEnd` — the kernel's own sector test — or null.
SmFace* faceLeaving(Plane* p, SmVertex* v, const SmCurve& c, double t, double tEnd, SmOrientType o) {
  SmTArray<SmFace*> around;
  v->GetFaces(around);
  for (ULONG i = 0; i < around.GetSize(); i++) {
    SmVertexuse* vu = nullptr;
    SmBoolean problem = FALSE;
    SmClassifyProblem why = SM_CP_NONE;
    // Validated even where a face has one sector at the vertex: an unvalidated
    // single sector is taken on trust, and a piece leaving a vertex two faces
    // share was given the wrong face by it (measured: a third of random orders).
    if (around[i]->FindVertexSector(v, c, nullptr, t, tEnd, o, p->brep->GetTolerance(), TRUE, vu, problem, why) == SM_SUCCESS && vu) {
      return around[i];
    }
  }
  return nullptr;
}

}  // namespace

// A new plane: one square face of side 2*half about the local origin, the
// XY plane's own face over that domain (measured: a tenth of the cost of a
// rectangle of four lines made into a face, and a drawing has a plane per
// connected piece). Handle, or a negative status.
API int sm_plane_begin(double half) {
  SmBrep* b = new (*SmApiGetOrCreateContext()) SmBrep();
  SmPlane* pl = nullptr;
  SmAxis2Placement xy(0, 0, 0, 1, 0, 0, 0, 1, 0);
  if (SmPlane::CreateCanonical(*SmApiGetOrCreateContext(), xy, pl) != SM_SUCCESS || !pl) { delete b; return -1; }
  SmFace* f = nullptr;
  SmStatus s = b->CreateFaceFromSurface(pl, SmExtent2d(-half, -half, half, half), f);
  if (s != SM_SUCCESS || !f) { delete b; return -(int)s - 1; }
  b->m_bEditingEnabled = TRUE;
  Plane* p = new Plane();
  p->brep = b;
  SmTArray<SmVertex*> vs;
  b->GetVertices(vs);
  for (ULONG i = 0; i < vs.GetSize(); i++) p->corners.push_back(vs[i]);
  g_planes.push_back(p);
  return (int)g_planes.size() - 1;
}

API void sm_plane_end(int h) {
  Plane* p = plane(h);
  if (!p) return;
  delete p->brep;
  delete p;
  g_planes[h] = nullptr;
}

// The plane's brep handed over whole as a brep handle (sm_face_* take it,
// face indices in sm_plane_faces's order) for a loop whose inside is several
// faces — one that crosses itself. The plane is spent. Handle, or -1.
API int sm_plane_keep(int h) {
  Plane* p = plane(h);
  if (!p) return -1;
  SmBrep* b = p->brep;
  p->brep = nullptr;
  delete p;
  g_planes[h] = nullptr;
  return keep(b);
}

// The kernel's own tolerance for a plane's topology — what two points within
// are one vertex to it, and what the drawing is scaled against.
API double sm_plane_tolerance(int h) {
  Plane* p = plane(h);
  return p ? (double)p->brep->GetTolerance() : NAN;
}

// Piece `tag` of the drawing: the whole profile curve `i`, in its own
// direction, as an edge from vertex v0 (at its start, (x0, y0)) to v1 (at its
// end, (x1, y1)); v0 == v1 for a closed curve. A vertex not made yet is made
// here, in the face the piece runs into; when neither is, the piece is the
// first of its drawing and goes into the one face there is. 0; -7 no face
// around the first vertex takes the piece (it runs along an edge, or out of
// the sheet); -9 neither vertex exists and the sheet has more than one face;
// else a negative kernel status less 100. -9 also when the first vertex of a
// later connected part lies on an edge or vertex already there.
API int sm_plane_edge(int h, int tag, int i, int v0, double x0, double y0, int v1, double x1, double y1) {
  Plane* p = plane(h);
  if (!p || i < 0 || i >= (int)g_profile.size() || v0 < 0 || v1 < 0) return -1;
  int top = std::max(v0, v1);
  if ((int)p->verts.size() <= top) p->verts.resize(top + 1, nullptr);
  SmCurve* c = g_profile[i];
  SmExtent1d iv = c->GetNaturalInterval();
  SmFace* f = nullptr;
  if (!p->verts[v0] && !p->verts[v1]) {
    // The first piece of a connected part of the drawing: with one face there
    // is nothing to ask; among several, the kernel says which holds the point.
    SmTArray<SmFace*> fs;
    faces(p->brep, fs);
    if (fs.GetSize() == 1) f = fs[0];
    else {
      SmPointClassification pc;
      if (p->brep->Point3DClassify(SmPoint3d(x0, y0, 0), SmTol::GetZoneTol3d(p->brep), TRUE, pc) != SM_SUCCESS
          || pc.GetPointClass() != SM_PC_FACE) return -9;
      f = (SmFace*)pc.GetObject();
    }
  } else if (p->verts[v0]) {
    f = faceLeaving(p, p->verts[v0], *c, iv.GetMin(), iv.GetMax(), SM_OT_SAME);
  } else {
    f = faceLeaving(p, p->verts[v1], *c, iv.GetMax(), iv.GetMin(), SM_OT_OPPOSITE);
  }
  if (!f) {
    // No sector takes the piece where it leaves its vertex — two edges leave
    // tangent to each other there (a fillet's arc beside the line it rounds
    // off), and the sector between them has no angle to test. The kernel
    // still knows which face holds the piece's middle.
    SmPoint3d mid;
    c->EvaluatePoint(0.5 * (iv.GetMin() + iv.GetMax()), mid);
    SmPointClassification pc;
    if (p->brep->Point3DClassify(mid, SmTol::GetZoneTol3d(p->brep), TRUE, pc) == SM_SUCCESS && pc.GetPointClass() == SM_PC_FACE) {
      f = (SmFace*)pc.GetObject();
    }
  }
  if (!f) return -7;
  for (int k = 0; k < 2; k++) {
    int v = k == 0 ? v0 : v1;
    if (p->verts[v]) continue;
    SmLoop* nl = nullptr;
    SmVertex* nv = nullptr;
    SmPoint3d pt(k == 0 ? x0 : x1, k == 0 ? y0 : y1, 0);
    if (p->brep->MakeVertexLoop(f, pt, nl, nv) != SM_SUCCESS || !nv) return -6;
    p->verts[v] = nv;
  }
  SmCurve* cp = nullptr;
  if (c->Copy(*SmApiGetOrCreateContext(), cp) != SM_SUCCESS || !cp) return -8;
  SmEdge* ne = nullptr;
  SmLoop* nl = nullptr;
  SmFace* nf = nullptr;
  SmStatus s = p->brep->MakeEdgeInFace(f, p->verts[v0], p->verts[v1], cp, nullptr, iv, SM_OT_SAME,
                                       p->brep->GetTolerance(), ne, nl, nf);
  if (s != SM_SUCCESS || !ne) { delete cp; return -(int)s - 100; }
  setTag(ne, tag);
  return 0;
}

// The plane's faces, as doubles: n; per face: outside (1 for the square's
// own face), a point strictly inside it (x, y; NaN where the kernel has none
// to give), loop count; per loop: outer (1/0), use count; per use: tag (-1
// for the square's edge), forward (1 when the loop runs the piece in its own
// direction), the vertex id it starts from (-1 for a square corner, -2 for a
// vertex the caller never named). Every loop is listed counter-clockwise
// about +z, the outer loop first.
API int sm_plane_faces(int h) {
  Plane* p = plane(h);
  if (!p) return -1;
  std::unordered_map<SmVertex*, int> vid;
  for (size_t i = 0; i < p->verts.size(); i++) if (p->verts[i] && !vid.count(p->verts[i])) vid[p->verts[i]] = (int)i;
  for (SmVertex* v : p->corners) if (!vid.count(v)) vid[v] = -1;
  std::vector<double>& o = g_planeOut;
  o.clear();
  SmTArray<SmFace*> fs;
  faces(p->brep, fs);
  o.push_back((double)fs.GetSize());
  // Every face lies on the one plane the square was made on; its normal is
  // read once, and each face's own side of it from its faceuse.
  double nz = 1;
  if (fs.GetSize()) {
    SmVector3d n(0, 0, 1);
    if (SmApiEvaluateSurfaceNormal(fs[0]->GetSurface(), SmVector2d(0, 0), n) == SM_SUCCESS) nz = n.z;
  }
  for (ULONG i = 0; i < fs.GetSize(); i++) {
    SmFace* f = fs[i];
    SmFaceuse* fu = f->GetUpwardFaceuse();
    bool ccw = (fu->GetOrientation() == SM_OT_SAME) == (nz > 0);
    SmTArray<SmLoopuse*> lus;
    fu->GetLoopuses(lus);
    bool outside = false;
    std::vector<double> body;
    body.push_back((double)lus.GetSize());
    for (ULONG k = 0; k < lus.GetSize(); k++) {
      SmTArray<SmEdgeuse*> eus;
      lus[k]->GetEdgeuses(eus);
      SmLoop* loop = lus[k]->GetLoop();
      body.push_back(loop && loop->IsOuterLoop() ? 1 : 0);
      body.push_back((double)eus.GetSize());
      std::vector<double> uses;
      for (ULONG j = 0; j < eus.GetSize(); j++) {
        SmEdgeuse* eu = eus[j];
        const SmEdge* e = eu->GetEdge();
        long tag = e ? tagOf(e) : -1;
        if (tag < 0) outside = true;
        bool fwd = eu->GetOrientation() == SM_OT_SAME;
        SmVertexuse* vu = eu->GetVertexuse();
        SmVertex* v = vu ? vu->GetVertex() : nullptr;
        int id = v && vid.count(v) ? vid[v] : -2;
        uses.push_back((double)tag);
        uses.push_back(fwd ? 1 : 0);
        uses.push_back((double)id);
      }
      if (!ccw) {
        // Walk it the other way: reverse the order of uses, flip each use's
        // direction, and start each from the vertex it used to end at.
        std::vector<double> r;
        ULONG m = eus.GetSize();
        for (ULONG j = 0; j < m; j++) {
          ULONG src = m - 1 - j;
          ULONG prev = (src + 1) % m;  // the use after src runs from src's end vertex
          r.push_back(uses[src * 3]);
          r.push_back(uses[src * 3 + 1] == 1 ? 0 : 1);
          r.push_back(uses[prev * 3 + 2]);
        }
        uses = r;
      }
      body.insert(body.end(), uses.begin(), uses.end());
    }
    o.push_back(outside ? 1 : 0);
    // A face split off the sheet keeps the sheet's whole parameter domain,
    // and the kernel's search for an inside point scans that domain and misses
    // a small face: its domain is first drawn in to its own boundary.
    SmPoint3d ip(NAN, NAN, NAN);
    if (!outside) {
      SmExtent2d dom;
      if (f->CalculateUVDomainFromUVTrimCurves(dom) == SM_SUCCESS) f->SetUVDomain(dom);
      if (SmApiFaceInternalPoint(f, ip) != SM_SUCCESS) ip.Set(NAN, NAN, NAN);
    }
    o.push_back(ip.x); o.push_back(ip.y);
    o.insert(o.end(), body.begin(), body.end());
  }
  return (int)o.size();
}

API const double* sm_plane_data() { return g_planeOut.data(); }

// ---- one loop as one face --------------------------------------------------

// A face bounded by the profile's curves, which must close head to tail into
// one or more loops that do not cross (SmApiCreatePlanarFaces). Handle, or a
// negative status. The profile is consumed.
API int sm_loop_face() {
  SmTArray<SmCurve*> a = profileArray();
  SmBrep* b = nullptr;
  SmApiStatus s = SmApiCreatePlanarFaces(a, b);
  if (s != SM_SUCCESS || !b) return -(int)s - 1;
  g_profile.clear();
  return keep(b);
}

// Where (x, y, z) lies against face i of brep h: 0 outside, 1 inside, 2 on an
// edge, 3 on a vertex; -1 for no such face.
API int sm_face_classify(int h, int i, double x, double y, double z) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return -1;
  SmPointClassification pc;
  if (f[i]->Point3DClassify(SmPoint3d(x, y, z), SmTol::GetZoneTol3d(b), TRUE, pc) != SM_SUCCESS) return -1;
  switch (pc.GetPointClass()) {
    case SM_PC_FACE: return 1;
    case SM_PC_EDGE: return 2;
    case SM_PC_VERTEX: return 3;
    default: return 0;
  }
}

// The area of face i of brep h, to the relative accuracy asked; NaN when it cannot be had.
API double sm_face_area(int h, int i, double accuracy) {
  SmBrep* b = get(h);
  if (!b) return NAN;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return NAN;
  double area = NAN;
  if (SmApiFaceComputeArea(f[i], accuracy, area) != SM_SUCCESS) return NAN;
  return area;
}

// A point strictly inside face i of brep h: out = x, y, z. 0, or -1.
API int sm_face_interior(int h, int i, double* out) {
  SmBrep* b = get(h);
  if (!b) return -1;
  SmTArray<SmFace*> f;
  faces(b, f);
  if (i < 0 || i >= (int)f.GetSize()) return -1;
  SmPoint3d p;
  if (SmApiFaceInternalPoint(f[i], p) != SM_SUCCESS) return -1;
  out[0] = p.x; out[1] = p.y; out[2] = p.z;
  return 0;
}

// ---- questions of the profile's curves --------------------------------------

// Where profile curves i and j meet, within `tol`: per solution 7 doubles —
// kind (0 a point, 1 an overlap), the parameter on i, on j, x, y, and for an
// overlap the parameters on i and j where it ends (NaN otherwise). The count,
// or a negative status. A pair that meets nowhere is 0.
API int sm_profile_intersect(int i, int j, double tol, double* out, int cap) {
  if (i < 0 || j < 0 || i >= (int)g_profile.size() || j >= (int)g_profile.size()) return -1;
  SmCurve* a = g_profile[i];
  SmCurve* b = g_profile[j];
  SmSolutionArray sols;
  SmStatus s = a->GlobalCurveIntersect(a->GetNaturalInterval(), *b, b->GetNaturalInterval(), tol, sols);
  if (s != SM_SUCCESS) return -(int)s - 1;
  int n = 0;
  for (ULONG k = 0; k < sols.GetSize() && (n + 1) * 7 <= cap; k++) {
    SmSolution& r = sols[k];
    bool range = r.m_eSolutionType == SM_ST_RANGE_OF_VALUES;
    SmPoint3d pt;
    a->EvaluatePoint(r.m_vStart[0], pt);
    double* o = out + n * 7;
    o[0] = range ? 1 : 0;
    o[1] = r.m_vStart[0]; o[2] = r.m_vStart[1];
    o[3] = pt.x; o[4] = pt.y;
    o[5] = range ? r.m_vEnd[0] : NAN;
    o[6] = range ? r.m_vEnd[1] : NAN;
    n++;
  }
  return n;
}

// Profile curve i's natural parameter range: out = min, max.
API int sm_profile_interval(int i, double* out) {
  if (i < 0 || i >= (int)g_profile.size()) return -1;
  SmExtent1d iv = g_profile[i]->GetNaturalInterval();
  out[0] = iv.GetMin(); out[1] = iv.GetMax();
  return 0;
}

// Profile curve i at parameter t: out = x, y, z, dx, dy, dz (the tangent).
API int sm_profile_at(int i, double t, double* out) {
  if (i < 0 || i >= (int)g_profile.size()) return -1;
  SmVector3d pd[2];
  if (g_profile[i]->Evaluate(t, 1, true, pd) != SM_SUCCESS) return -2;
  out[0] = pd[0].x; out[1] = pd[0].y; out[2] = pd[0].z;
  out[3] = pd[1].x; out[4] = pd[1].y; out[5] = pd[1].z;
  return 0;
}

// The parameter of profile curve i's point nearest (x, y, 0), and how far: out = t, distance.
API int sm_profile_nearest(int i, double x, double y, double* out) {
  if (i < 0 || i >= (int)g_profile.size()) return -1;
  SmPoint3d q;
  double t = NAN, d = NAN;
  if (SmApiCurveClosestPoint(g_profile[i], SmPoint3d(x, y, 0), q, t, d) != SM_SUCCESS) return -2;
  out[0] = t; out[1] = d;
  return 0;
}

// Profile curve i's box: out = xmin, ymin, xmax, ymax.
API int sm_profile_box(int i, double* out) {
  if (i < 0 || i >= (int)g_profile.size()) return -1;
  SmExtent3d box;
  if (g_profile[i]->CalculateBoundingBox(g_profile[i]->GetNaturalInterval(), &box) != SM_SUCCESS) return -2;
  out[0] = box.GetMin().x; out[1] = box.GetMin().y; out[2] = box.GetMax().x; out[3] = box.GetMax().y;
  return 0;
}

// ---- memory -----------------------------------------------------------------

API double sm_heap_in_use() { return (double)mallinfo().uordblks; }
API double sm_live_breps() {
  int n = 0;
  for (SmBrep* b : g_breps) n += b != nullptr;
  return n;
}
