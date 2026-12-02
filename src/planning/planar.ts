import type { Mask, Point, Road } from "../model";
import {
  distance,
  inside,
  intersection,
  lerp,
  nearest,
  segments,
} from "../geometry";

export type Line = { a: Point; b: Point; road?: Road; virtual?: boolean };
export const EPS = 1e-4;
export const signedArea = (p: Point[]) =>
  p.reduce((s, a, i) => {
    const b = p[(i + 1) % p.length];
    return s + a.x * b.y - b.x * a.y;
  }, 0) / 2;
export const area = (p: Point[]) => Math.abs(signedArea(p));
export const perimeter = (p: Point[]) =>
  p.reduce((s, a, i) => s + distance(a, p[(i + 1) % p.length]), 0);
export function bounds(p: Point[]) {
  return {
    minX: Math.min(...p.map((q) => q.x)),
    minY: Math.min(...p.map((q) => q.y)),
    maxX: Math.max(...p.map((q) => q.x)),
    maxY: Math.max(...p.map((q) => q.y)),
  };
}
export function center(p: Point[]): Point {
  const a = signedArea(p);
  if (Math.abs(a) < EPS) return p[0];
  let x = 0,
    y = 0;
  p.forEach((q, i) => {
    const r = p[(i + 1) % p.length],
      c = q.x * r.y - r.x * q.y;
    x += (q.x + r.x) * c;
    y += (q.y + r.y) * c;
  });
  return { x: x / (6 * a), y: y / (6 * a) };
}
export function onBoundary(p: Point, poly: Point[], tolerance = EPS) {
  return poly.some(
    (a, i) =>
      distance(p, nearest(p, a, poly[(i + 1) % poly.length])) <= tolerance,
  );
}
export const contains = (p: Point, poly: Point[]) =>
  inside(p, poly) || onBoundary(p, poly);
export function squash(input: Point[]) {
  const p = input.filter((q, i) => i === 0 || distance(q, input[i - 1]) > EPS);
  if (p.length > 1 && distance(p[0], p.at(-1)!) < EPS) p.pop();
  let changed = true;
  while (changed && p.length > 2) {
    changed = false;
    for (let i = 0; i < p.length; i++)
      if (
        distance(p[i], p[(i + 1) % p.length]) < EPS ||
        distance(p[(i + p.length - 1) % p.length], p[(i + 1) % p.length]) < EPS
      ) {
        p.splice(i, 1);
        changed = true;
        break;
      }
  }
  return p;
}
export function clip(
  a: Point,
  b: Point,
  poly: Point[],
  masks: Mask[] = [],
): Line[] {
  const cuts = [0, 1];
  for (const ring of [poly, ...masks.map((m) => m.points)])
    ring.forEach((c, i) => {
      const h = intersection(a, b, c, ring[(i + 1) % ring.length]);
      if (h) cuts.push(Math.max(0, Math.min(1, h.t)));
    });
  cuts.sort((a, b) => a - b);
  const ts = cuts.filter((t, i) => !i || t - cuts[i - 1] > 1e-7),
    out: Line[] = [];
  for (let i = 1; i < ts.length; i++) {
    const mid = lerp(a, b, (ts[i - 1] + ts[i]) / 2);
    if (
      contains(mid, poly) &&
      !masks.some((m) => inside(mid, m.points) || onBoundary(mid, m.points))
    )
      out.push({ a: lerp(a, b, ts[i - 1]), b: lerp(a, b, ts[i]) });
  }
  return out.filter((l) => distance(l.a, l.b) > EPS);
}
export function visible(a: Point, b: Point, poly: Point[], masks: Mask[]) {
  const length = distance(a, b);
  return (
    length > EPS &&
    Math.abs(
      clip(a, b, poly, masks).reduce((s, l) => s + distance(l.a, l.b), 0) -
        length,
    ) < EPS
  );
}

export type Arrangement = {
  nodes: Point[];
  edges: { a: number; b: number; line: Line }[];
  faces: Point[][];
};
// Split at all intersections AND collinear endpoint contacts, then walk half-edges.
// This is an arrangement, not a rewrite of the protected manual polylines.
export function arrange(input: Line[], withFaces = true): Arrangement {
  const lines = input.filter((l) => distance(l.a, l.b) > EPS),
    cuts = lines.map((l) => [
      { t: 0, p: l.a },
      { t: 1, p: l.b },
    ]);
  const boxes = lines.map((l) => ({
    minX: Math.min(l.a.x, l.b.x),
    maxX: Math.max(l.a.x, l.b.x),
    minY: Math.min(l.a.y, l.b.y),
    maxY: Math.max(l.a.y, l.b.y),
  }));
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const bi = boxes[i],
        bj = boxes[j];
      if (
        bi.maxX + EPS < bj.minX ||
        bj.maxX + EPS < bi.minX ||
        bi.maxY + EPS < bj.minY ||
        bj.maxY + EPS < bi.minY
      )
        continue;
      const a = lines[i],
        b = lines[j],
        h = intersection(a.a, a.b, b.a, b.b);
      if (h) {
        cuts[i].push({ t: h.t, p: h.point });
        cuts[j].push({ t: h.u, p: h.point });
      } else
        for (const [source, target] of [
          [i, j],
          [j, i],
        ])
          for (const p of [lines[source].a, lines[source].b]) {
            const l = lines[target],
              q = nearest(p, l.a, l.b);
            if (distance(p, q) < EPS) {
              const length = distance(l.a, l.b);
              cuts[target].push({ p, t: distance(l.a, q) / length });
            }
          }
    }
  const nodes: Point[] = [],
    spatial = new Map<string, number[]>(),
    edges: Arrangement["edges"] = [],
    seen = new Set<string>();
  const node = (p: Point) => {
    const x = Math.round(p.x / EPS),
      y = Math.round(p.y / EPS);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const id of spatial.get(`${x + dx},${y + dy}`) ?? [])
          if (distance(p, nodes[id]) < EPS * 2) return id;
    const id = nodes.length;
    nodes.push(p);
    const key = `${x},${y}`;
    spatial.set(key, [...(spatial.get(key) ?? []), id]);
    return id;
  };
  lines.forEach((l, i) => {
    const c = cuts[i].sort((a, b) => a.t - b.t);
    for (let k = 1; k < c.length; k++) {
      if (distance(c[k - 1].p, c[k].p) < EPS) continue;
      const a = node(c[k - 1].p),
        b = node(c[k].p),
        key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (a === b || seen.has(key)) continue;
      seen.add(key);
      edges.push({ a, b, line: l });
    }
  });
  const faces: Point[][] = [];
  if (withFaces) {
    const adj = nodes.map(() => [] as number[]);
    edges.forEach((e) => {
      adj[e.a].push(e.b);
      adj[e.b].push(e.a);
    });
    adj.forEach((neighbours, i) =>
      neighbours.sort(
        (a, b) =>
          Math.atan2(nodes[a].y - nodes[i].y, nodes[a].x - nodes[i].x) -
          Math.atan2(nodes[b].y - nodes[i].y, nodes[b].x - nodes[i].x),
      ),
    );
    const visited = new Set<string>();
    for (const edge of edges)
      for (const start of [
        [edge.a, edge.b],
        [edge.b, edge.a],
      ]) {
        if (visited.has(`${start[0]}:${start[1]}`)) continue;
        let [u, v] = start;
        const ring: Point[] = [];
        let closed = false;
        for (let guard = 0; guard <= edges.length * 2; guard++) {
          const key = `${u}:${v}`;
          if (visited.has(key)) {
            closed = u === start[0] && v === start[1];
            break;
          }
          visited.add(key);
          ring.push(nodes[u]);
          const next = adj[v],
            reverse = next.indexOf(u),
            w = next[(reverse - 1 + next.length) % next.length];
          u = v;
          v = w;
        }
        const p = squash(ring);
        if (closed && p.length >= 3 && signedArea(p) > EPS) faces.push(p);
      }
  }
  return { nodes, edges, faces };
}
export function roadLines(
  roads: Road[],
  poly?: Point[],
  masks: Mask[] = [],
): Line[] {
  return segments(roads.filter((r) => r.layer === "ground")).flatMap((s) =>
    (poly ? clip(s.a, s.b, poly, masks) : [{ a: s.a, b: s.b }]).map((l) => ({
      ...l,
      road: s.road,
    })),
  );
}
export const boundaryLines = (p: Point[]): Line[] =>
  p.map((a, i) => ({ a, b: p[(i + 1) % p.length], virtual: true }));

export type Split = { a: Point[]; b: Point[]; chord: Line };
export function splitPolygon(
  poly: Point[],
  angle: number,
  fraction: number,
  snap: number,
): Split | null {
  const dir = { x: Math.cos(angle), y: Math.sin(angle) },
    normal = { x: -dir.y, y: dir.x };
  const values = poly.map((p) => p.x * normal.x + p.y * normal.y),
    min = Math.min(...values),
    max = Math.max(...values),
    offset = min + (max - min) * fraction;
  const hits: { point: Point; edge: number; t: number }[] = [];
  poly.forEach((a, i) => {
    const j = (i + 1) % poly.length,
      da = values[i] - offset,
      db = values[j] - offset;
    if (Math.abs(da - db) < EPS || da * db > 0) return;
    let t = da / (da - db),
      point = lerp(a, poly[j], t);
    if (distance(point, a) < snap) {
      t = 0;
      point = a;
    } else if (distance(point, poly[j]) < snap) {
      t = 1;
      point = poly[j];
    }
    if (!hits.some((h) => distance(h.point, point) < EPS))
      hits.push({ point, edge: i, t });
  });
  hits.sort(
    (a, b) => (a.point.x - b.point.x) * dir.x + (a.point.y - b.point.y) * dir.y,
  );
  let best: Split | null = null,
    bestBalance = 0;
  for (let i = 1; i < hits.length; i++) {
    const first = hits[i - 1],
      second = hits[i];
    if (!contains(lerp(first.point, second.point, 0.5), poly)) continue;
    const expanded: Point[] = [];
    poly.forEach((p, j) => {
      expanded.push(p);
      for (const h of [first, second]
        .filter((h) => h.edge === j && h.t > EPS && h.t < 1 - EPS)
        .sort((a, b) => a.t - b.t))
        expanded.push(h.point);
    });
    const ia = expanded.findIndex((p) => distance(p, first.point) < EPS),
      ib = expanded.findIndex((p) => distance(p, second.point) < EPS);
    if (ia < 0 || ib < 0 || ia === ib) continue;
    const walk = (a: number, b: number) => {
      const out: Point[] = [];
      for (
        let k = a;
        out.length <= expanded.length;
        k = (k + 1) % expanded.length
      ) {
        out.push(expanded[k]);
        if (k === b) break;
      }
      return squash(out);
    };
    const a = walk(ia, ib),
      b = walk(ib, ia),
      aa = area(a),
      ab = area(b);
    if (
      a.length < 3 ||
      b.length < 3 ||
      Math.abs(aa + ab - area(poly)) > Math.max(EPS, area(poly) * 1e-6)
    )
      continue;
    const balance = Math.min(aa, ab);
    if (balance > bestBalance) {
      bestBalance = balance;
      best = { a, b, chord: { a: first.point, b: second.point } };
    }
  }
  return best;
}
export function projectionSpan(poly: Point[], angle: number) {
  const v = poly.map((p) => p.x * Math.cos(angle) + p.y * Math.sin(angle));
  return Math.max(...v) - Math.min(...v);
}
