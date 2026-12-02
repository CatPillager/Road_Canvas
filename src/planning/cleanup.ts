import type { GenerationMetrics, Mask, Point, Road } from "../model";
import { distance, inside, lerp, nearest } from "../geometry";
import {
  arrange,
  area,
  center,
  onBoundary,
  roadLines,
  visible,
} from "./planar";

type CleanResult = { roads: Road[]; metrics: GenerationMetrics };
export function cleanup(
  raw: Road[],
  fixed: Road[],
  poly: Point[],
  masks: Mask[],
  spacing: number,
): CleanResult {
  const fixedLines = roadLines(fixed, poly),
    fixedIds = new Set(fixed.map((r) => r.id));
  // Keep fixed geometry authoritative and deduplicate overlapping candidate edges.
  const planar = arrange([...fixedLines, ...roadLines(raw, poly)], false);
  const parts = planar.edges.map((e) => ({
    a: e.a,
    b: e.b,
    road: e.line.road!,
  }));
  const removed = new Set<number>();
  let repairs = 0;
  const adjacent = () => {
    const adj = new Map<number, number[]>();
    parts.forEach((e, i) => {
      if (removed.has(i)) return;
      for (const id of [e.a, e.b]) {
        const entries = adj.get(id) ?? [];
        entries.push(i);
        adj.set(id, entries);
      }
    });
    return adj;
  };
  const generated = (i: number) => !fixedIds.has(parts[i].road.id);
  // Resolve tiny angles only by dropping generated edges, never editing a main road.
  for (const [node, indices] of adjacent())
    for (let i = 0; i < indices.length; i++)
      for (let j = i + 1; j < indices.length; j++) {
        const ai = indices[i],
          bi = indices[j];
        if (removed.has(ai) || removed.has(bi)) continue;
        const a = parts[ai],
          b = parts[bi],
          origin = planar.nodes[node],
          pa = planar.nodes[a.a === node ? a.b : a.a],
          pb = planar.nodes[b.a === node ? b.b : b.a];
        const cosine =
          ((pa.x - origin.x) * (pb.x - origin.x) +
            (pa.y - origin.y) * (pb.y - origin.y)) /
          (distance(pa, origin) * distance(pb, origin));
        if (cosine > Math.cos((22 * Math.PI) / 180)) {
          const drop =
            generated(ai) && generated(bi)
              ? a.road.level > b.road.level
                ? ai
                : b.road.level > a.road.level
                  ? bi
                  : distance(origin, pa) < distance(origin, pb)
                    ? ai
                    : bi
              : generated(ai)
                ? ai
                : generated(bi)
                  ? bi
                  : null;
          if (drop !== null) removed.add(drop);
        }
      }
  // One conservative endpoint repair pass. Later planarization splits new crossings.
  const additions: Road[] = [];
  for (const [node, indices] of adjacent()) {
    if (indices.length !== 1 || !generated(indices[0]) || repairs >= 24)
      continue;
    const p = planar.nodes[node];
    if (onBoundary(p, poly, spacing * 0.03)) continue;
    const e = parts[indices[0]],
      parent = planar.nodes[e.a === node ? e.b : e.a];
    let closest: Point | null = null,
      best = spacing * 0.7;
    parts.forEach((other, i) => {
      if (removed.has(i) || other.a === node || other.b === node) return;
      const a = planar.nodes[other.a],
        b = planar.nodes[other.b],
        q = nearest(p, a, b),
        d = distance(p, q);
      if (d < spacing * 0.08 || d >= best) return;
      const dot =
        ((p.x - parent.x) * (q.x - p.x) + (p.y - parent.y) * (q.y - p.y)) /
        (distance(p, parent) * d);
      if (dot < 0.15 || !visible(p, q, poly, masks)) return;
      const mid = lerp(p, q, 0.5);
      if (distance(mid, nearest(mid, parent, p)) < spacing * 0.08) return;
      best = d;
      closest = q;
    });
    if (closest) {
      additions.push({
        ...e.road,
        id: `repair-${repairs++}`,
        points: [p, closest],
      });
    }
  }
  if (additions.length) {
    const retained = parts
      .filter((_, i) => !removed.has(i) && generated(i))
      .map((e) => ({
        ...e.road,
        points: [planar.nodes[e.a], planar.nodes[e.b]],
      }));
    // Re-enter once with repairs disabled by making each repair a normal candidate.
    return finalize(
      [...retained, ...additions],
      fixed,
      poly,
      masks,
      spacing,
      removed.size,
    );
  }
  return finalize(
    parts
      .filter((_, i) => !removed.has(i) && generated(i))
      .map((e) => ({
        ...e.road,
        points: [planar.nodes[e.a], planar.nodes[e.b]],
      })),
    fixed,
    poly,
    masks,
    spacing,
    removed.size,
  );
}

function finalize(
  raw: Road[],
  fixed: Road[],
  poly: Point[],
  masks: Mask[],
  spacing: number,
  removedBefore: number,
): CleanResult {
  const fixedIds = new Set(fixed.map((r) => r.id)),
    planar = arrange(
      [...roadLines(fixed, poly), ...roadLines(raw, poly)],
      false,
    );
  const parts = planar.edges.map((e) => ({
      a: e.a,
      b: e.b,
      road: e.line.road!,
    })),
    deleted = new Set<number>();
  const isGenerated = (i: number) => !fixedIds.has(parts[i].road.id);
  const adjacency = () => {
    const map = new Map<number, number[]>();
    parts.forEach((e, i) => {
      if (deleted.has(i)) return;
      for (const n of [e.a, e.b]) map.set(n, [...(map.get(n) ?? []), i]);
    });
    return map;
  };
  parts.forEach((e, i) => {
    if (
      isGenerated(i) &&
      distance(planar.nodes[e.a], planar.nodes[e.b]) < spacing * 0.13
    )
      deleted.add(i);
  });
  // Remove redundant close parallel runs, but not legitimate shared junctions.
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      if (
        deleted.has(i) ||
        deleted.has(j) ||
        (!isGenerated(i) && !isGenerated(j))
      )
        continue;
      const a = planar.nodes[parts[i].a],
        b = planar.nodes[parts[i].b],
        c = planar.nodes[parts[j].a],
        d = planar.nodes[parts[j].b],
        la = distance(a, b),
        lb = distance(c, d);
      const cosine = Math.abs(
        ((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y)) / (la * lb),
      );
      if (cosine < 0.994) continue;
      const shorter = la < lb ? i : j,
        first = shorter === i ? a : c,
        last = shorter === i ? b : d,
        otherA = shorter === i ? c : a,
        otherB = shorter === i ? d : b;
      if (
        ![0.2, 0.5, 0.8].every((t) => {
          const p = lerp(first, last, t);
          return distance(p, nearest(p, otherA, otherB)) < spacing * 0.16;
        })
      )
        continue;
      const drop = !isGenerated(i)
        ? j
        : !isGenerated(j)
          ? i
          : parts[i].road.level !== parts[j].road.level
            ? parts[i].road.level > parts[j].road.level
              ? i
              : j
            : shorter;
      deleted.add(drop);
    }
  // Repairs also obey the angle constraint. Removing one edge is safer than a
  // visually plausible but invalid five-way or near-parallel junction.
  for (const [n, indices] of adjacency())
    for (let x = 0; x < indices.length; x++)
      for (let y = x + 1; y < indices.length; y++) {
        const i = indices[x],
          j = indices[y];
        if (deleted.has(i) || deleted.has(j)) continue;
        const a = planar.nodes[parts[i].a === n ? parts[i].b : parts[i].a],
          b = planar.nodes[parts[j].a === n ? parts[j].b : parts[j].a],
          p = planar.nodes[n];
        const cos =
          ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) /
          (distance(a, p) * distance(b, p));
        if (cos > Math.cos((22 * Math.PI) / 180)) {
          const choice =
            isGenerated(i) && isGenerated(j)
              ? parts[i].road.level >= parts[j].road.level
                ? i
                : j
              : isGenerated(i)
                ? i
                : isGenerated(j)
                  ? j
                  : null;
          if (choice !== null) deleted.add(choice);
        }
      }
  // Automatic streets do not create excessive arms at a junction. A complex
  // intersection explicitly drawn by the user is always retained as-is.
  for (const [, indices] of adjacency()) {
    const protectedCount = indices.filter((i) => !isGenerated(i)).length,
      limit = Math.max(4, protectedCount);
    const candidates = indices
      .filter(isGenerated)
      .sort(
        (i, j) =>
          parts[j].road.level - parts[i].road.level ||
          distance(planar.nodes[parts[i].a], planar.nodes[parts[i].b]) -
            distance(planar.nodes[parts[j].a], planar.nodes[parts[j].b]),
      );
    let count = indices.length;
    for (const i of candidates) {
      if (count <= limit) break;
      deleted.add(i);
      count--;
    }
  }
  // Crop-edge exits are intentional; only interior generated leaves are peeled.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [n, indices] of adjacency())
      if (
        indices.length === 1 &&
        isGenerated(indices[0]) &&
        !onBoundary(planar.nodes[n], poly, spacing * 0.03)
      ) {
        deleted.add(indices[0]);
        changed = true;
      }
  }
  const adj = adjacency(),
    reachable = new Set<number>(),
    queue: number[] = [];
  parts.forEach((e, i) => {
    if (!deleted.has(i) && !isGenerated(i))
      for (const n of [e.a, e.b])
        if (!reachable.has(n)) {
          reachable.add(n);
          queue.push(n);
        }
  });
  for (let head = 0; head < queue.length; head++)
    for (const i of adj.get(queue[head]) ?? []) {
      const e = parts[i],
        other = e.a === queue[head] ? e.b : e.a;
      if (!reachable.has(other)) {
        reachable.add(other);
        queue.push(other);
      }
    }
  let detached = 0;
  parts.forEach((e, i) => {
    if (!deleted.has(i) && isGenerated(i) && !reachable.has(e.a)) {
      deleted.add(i);
      detached++;
    }
  });
  let index = 0;
  const roads = parts.flatMap((e, i) =>
    !deleted.has(i) &&
    isGenerated(i) &&
    visible(planar.nodes[e.a], planar.nodes[e.b], poly, masks)
      ? [
          {
            ...e.road,
            id: `clean-${index++}`,
            points: [planar.nodes[e.a], planar.nodes[e.b]],
          },
        ]
      : [],
  );
  const final = arrange([...roadLines(fixed, poly), ...roadLines(roads, poly)]),
    degrees = new Map<number, number>(),
    hasGenerated = new Set<number>();
  final.edges.forEach((e) => {
    degrees.set(e.a, (degrees.get(e.a) ?? 0) + 1);
    degrees.set(e.b, (degrees.get(e.b) ?? 0) + 1);
    if (e.line.road && !fixedIds.has(e.line.road.id)) {
      hasGenerated.add(e.a);
      hasGenerated.add(e.b);
    }
  });
  let dead = 0,
    exits = 0,
    junctions = 0;
  for (const [n, degree] of degrees) {
    if (degree >= 3) junctions++;
    if (degree === 1 && hasGenerated.has(n)) {
      if (onBoundary(final.nodes[n], poly, spacing * 0.03)) exits++;
      else dead++;
    }
  }
  return {
    roads,
    metrics: {
      connectors: roads.filter((r) => r.role === "connector").length,
      localRoads: roads.filter((r) => r.role === "local").length,
      blocks: final.faces.filter(
        (f) =>
          area(f) > spacing ** 2 * 0.06 &&
          !masks.some((m) => inside(center(f), m.points)),
      ).length,
      internalDeadEnds: dead,
      boundaryExits: exits,
      removed: removedBefore + deleted.size,
      junctions,
      disconnected: detached,
    },
  };
}
