import type { Graph, Mask, Point, Road } from "./model";
export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
export function inside(p: Point, poly: Point[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      c = !c;
  }
  return c;
}
export function intersection(
  a: Point,
  b: Point,
  c: Point,
  d: Point,
): { point: Point; t: number; u: number } | null {
  const rx = b.x - a.x,
    ry = b.y - a.y,
    sx = d.x - c.x,
    sy = d.y - c.y,
    den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-8) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den,
    u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  return t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7
    ? { point: lerp(a, b, t), t, u }
    : null;
}
export function nearest(p: Point, a: Point, b: Point) {
  const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  return lerp(
    a,
    b,
    l
      ? Math.max(
          0,
          Math.min(
            1,
            ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l,
          ),
        )
      : 0,
  );
}
export const segments = (roads: Road[]) =>
  roads.flatMap((r) =>
    r.points.slice(1).map((b, i) => ({ a: r.points[i], b, road: r })),
  );
export function validPolygon(points: Point[]) {
  if (points.length < 3) return false;
  const area = Math.abs(
    points.reduce((s, p, i) => {
      const q = points[(i + 1) % points.length];
      return s + p.x * q.y - q.x * p.y;
    }, 0) / 2,
  );
  if (area < 16) return false;
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      if (
        intersection(
          points[i],
          points[(i + 1) % points.length],
          points[j],
          points[(j + 1) % points.length],
        )
      )
        return false;
    }
  return true;
}
export function blocked(a: Point, b: Point, poly: Point[], masks: Mask[]) {
  if (!inside(a, poly) || !inside(b, poly) || !inside(lerp(a, b, 0.5), poly))
    return true;
  // Exact boundary intersections prevent tunnelling through narrow masks/concave regions.
  if (
    poly.some((c, i) => {
      const hit = intersection(a, b, c, poly[(i + 1) % poly.length]);
      return hit && hit.t > 1e-6 && hit.t < 1 - 1e-6;
    })
  )
    return true;
  return masks.some(
    (m) =>
      inside(a, m.points) ||
      inside(b, m.points) ||
      m.points.some((c, i) =>
        intersection(a, b, c, m.points[(i + 1) % m.points.length]),
      ),
  );
}
// Derive graph junctions without changing protected manual polylines.
export function buildGraph(roads: Road[]): Graph {
  const ss = segments(roads),
    cuts = ss.map((s) => [
      { t: 0, p: s.a },
      { t: 1, p: s.b },
    ]);
  const boxes = ss.map((s) => ({
    minX: Math.min(s.a.x, s.b.x),
    maxX: Math.max(s.a.x, s.b.x),
    minY: Math.min(s.a.y, s.b.y),
    maxY: Math.max(s.a.y, s.b.y),
  }));
  for (let i = 0; i < ss.length; i++)
    for (let j = i + 1; j < ss.length; j++) {
      if (ss[i].road.layer !== ss[j].road.layer) continue;
      const a = boxes[i],
        b = boxes[j];
      if (
        a.maxX + 1e-4 < b.minX ||
        b.maxX + 1e-4 < a.minX ||
        a.maxY + 1e-4 < b.minY ||
        b.maxY + 1e-4 < a.minY
      )
        continue;
      // Elevated roads only connect along the same manually drawn polyline.
      if (ss[i].road.layer === "elevated" && ss[i].road.id !== ss[j].road.id)
        continue;
      const h = intersection(ss[i].a, ss[i].b, ss[j].a, ss[j].b);
      if (h) {
        cuts[i].push({ t: h.t, p: h.point });
        cuts[j].push({ t: h.u, p: h.point });
      } else {
        for (const [source, target] of [
          [i, j],
          [j, i],
        ])
          for (const p of [ss[source].a, ss[source].b]) {
            const l = ss[target],
              q = nearest(p, l.a, l.b),
              length = distance(l.a, l.b);
            if (length > 1e-7 && distance(p, q) < 1e-4)
              cuts[target].push({ p: q, t: distance(l.a, q) / length });
          }
      }
    }
  const nodes: Graph["nodes"] = [],
    edges: Graph["edges"] = [],
    map = new Map<string, number[]>();
  const node = (p: Point, r: Road) => {
    const layer = r.layer === "elevated" ? r.id : "ground",
      x = Math.round(p.x / 1e-4),
      y = Math.round(p.y / 1e-4);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const index of map.get(`${layer}:${x + dx},${y + dy}`) ?? [])
          if (distance(p, nodes[index]) < 2e-4) return nodes[index].id;
    const id = `n${nodes.length}`,
      key = `${layer}:${x},${y}`,
      index = nodes.length;
    nodes.push({ ...p, id, layer: r.layer });
    map.set(key, [...(map.get(key) ?? []), index]);
    return id;
  };
  ss.forEach((s, i) => {
    const ps = cuts[i]
      .sort((a, b) => a.t - b.t)
      .filter((p, k, a) => !k || Math.abs(p.t - a[k - 1].t) > 1e-6);
    for (let j = 1; j < ps.length; j++) {
      const from = node(ps[j - 1].p, s.road),
        to = node(ps[j].p, s.road);
      if (from !== to)
        edges.push({ id: `e${edges.length}`, roadId: s.road.id, from, to });
    }
  });
  return { nodes, edges };
}
