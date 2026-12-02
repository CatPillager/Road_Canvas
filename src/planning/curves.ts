import type { District, Mask, Point, Road } from "../model";
import { distance, intersection, lerp, nearest, segments } from "../geometry";
import { boundaryLines, bounds, roadLines, squash, visible } from "./planar";

type CurvedResult = {
  roads: Road[];
  districts: District[];
  applied: number;
  curvedRoads: number;
};
// One low-frequency displacement field for the whole network, not unrelated
// Bezier handles on each edge. Shared junctions receive exactly the same map.
// Protected geometry and all constraints are stationary anchors.
export function curveNetwork(
  roads: Road[],
  fixed: Road[],
  districts: District[],
  poly: Point[],
  masks: Mask[],
  spacing: number,
  strength: number,
  seed: number,
): CurvedResult {
  if (strength <= 0) return { roads, districts, applied: 0, curvedRoads: 0 };
  const box = bounds(poly),
    anchors = [
      ...boundaryLines(poly),
      ...roadLines(fixed, poly),
      ...masks.flatMap((m) => boundaryLines(m.points)),
    ];
  const phase = (((seed >>> 0) % 997) / 997) * Math.PI * 2,
    wavelength = spacing * 7;
  const baseField = (p: Point) => {
    let gap = Infinity;
    for (const l of anchors)
      gap = Math.min(gap, distance(p, nearest(p, l.a, l.b)));
    if (gap < 0.001) return { x: 0, y: 0 };
    const gate = 1 - Math.exp(-((gap / (spacing * 0.75)) ** 2));
    const u = ((p.x - box.minX) / wavelength) * Math.PI * 2 + phase,
      v = ((p.y - box.minY) / (wavelength * 0.86)) * Math.PI * 2 + phase * 0.71;
    return {
      x: gate * (Math.sin(v) * 0.68 + Math.sin(u * 0.62 + v * 0.45) * 0.18),
      y: gate * (Math.sin(u) * 0.58 + Math.sin(v * 0.63 - u * 0.38) * 0.18),
    };
  };
  const fieldCache = new Map<string, Point>();
  const field = (p: Point) => {
    const key = `${p.x.toFixed(6)},${p.y.toFixed(6)}`;
    let result = fieldCache.get(key);
    if (!result) {
      result = baseField(p);
      fieldCache.set(key, result);
    }
    return result;
  };
  for (const fraction of [1, 0.65, 0.4, 0.22]) {
    const amplitude = spacing * (strength / 100) * fraction * 0.95;
    const map = (p: Point): Point => {
      const f = field(p);
      return { x: p.x + f.x * amplitude, y: p.y + f.y * amplitude };
    };
    const warp = (points: Point[], closed = false) => {
      const out: Point[] = [];
      const count = closed ? points.length : points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = points[i],
          b = points[(i + 1) % points.length],
          n = Math.max(
            2,
            Math.min(48, Math.ceil(distance(a, b) / (spacing * 0.16))),
          );
        for (let k = 0; k < n; k++) out.push(map(lerp(a, b, k / n)));
      }
      if (!closed) out.push(map(points.at(-1)!));
      return closed ? squash(out) : out;
    };
    const candidate = roads.map((r) => ({ ...r, points: warp(r.points) }));
    if (!validCurves(candidate, fixed, poly, masks)) continue;
    const curvedRoads = candidate.filter((r) => {
      const a = r.points[0],
        b = r.points.at(-1)!;
      return r.points.some(
        (p) => distance(p, nearest(p, a, b)) > spacing * 0.004,
      );
    }).length;
    return {
      roads: candidate,
      districts: districts.map((d) => ({ ...d, points: warp(d.points, true) })),
      applied: strength * fraction,
      curvedRoads,
    };
  }
  return { roads, districts, applied: 0, curvedRoads: 0 };
}

function validCurves(
  roads: Road[],
  fixed: Road[],
  poly: Point[],
  masks: Mask[],
) {
  const ss = segments([...fixed.filter((r) => r.layer === "ground"), ...roads]),
    fixedIds = new Set(fixed.map((r) => r.id));
  const boxes = ss.map((s) => ({
    minX: Math.min(s.a.x, s.b.x),
    maxX: Math.max(s.a.x, s.b.x),
    minY: Math.min(s.a.y, s.b.y),
    maxY: Math.max(s.a.y, s.b.y),
  }));
  const endpoint = (p: Point, r: Road) =>
    distance(p, r.points[0]) < 0.002 || distance(p, r.points.at(-1)!) < 0.002;
  for (const s of ss)
    if (!fixedIds.has(s.road.id) && !visible(s.a, s.b, poly, masks))
      return false;
  for (let i = 0; i < ss.length; i++)
    for (let j = i + 1; j < ss.length; j++) {
      const a = ss[i],
        b = ss[j],
        af = fixedIds.has(a.road.id),
        bf = fixedIds.has(b.road.id);
      if (af && bf) continue;
      const x = boxes[i],
        y = boxes[j];
      if (
        x.maxX + 0.001 < y.minX ||
        y.maxX + 0.001 < x.minX ||
        x.maxY + 0.001 < y.minY ||
        y.maxY + 0.001 < x.minY
      )
        continue;
      const hit = intersection(a.a, a.b, b.a, b.b);
      if (!hit) continue;
      if (a.road.id === b.road.id) {
        if (
          ![a.a, a.b].some(
            (p) => distance(p, b.a) < 0.002 || distance(p, b.b) < 0.002,
          )
        )
          return false;
        continue;
      }
      // Every newly created crossing would change the graph; reject the field.
      if (
        (!af && !endpoint(hit.point, a.road)) ||
        (!bf && !endpoint(hit.point, b.road))
      )
        return false;
      const vectors = (s: typeof a) =>
        [s.a, s.b]
          .filter((p) => distance(p, hit.point) > 0.002)
          .map((p) => ({ x: p.x - hit.point.x, y: p.y - hit.point.y }));
      for (const v of vectors(a))
        for (const w of vectors(b)) {
          const cos =
            (v.x * w.x + v.y * w.y) /
            (Math.hypot(v.x, v.y) * Math.hypot(w.x, w.y));
          if (cos > Math.cos((20 * Math.PI) / 180)) return false;
        }
    }
  return true;
}
