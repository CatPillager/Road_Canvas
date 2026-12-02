import type {
  Config,
  District,
  GenerationReport,
  Point,
  Project,
  Region,
  Road,
} from "../model";
import { distance, inside, lerp, nearest } from "../geometry";
import {
  area,
  arrange,
  boundaryLines,
  bounds,
  center,
  clip,
  contains,
  onBoundary,
  perimeter,
  projectionSpan,
  roadLines,
  splitPolygon,
  visible,
} from "./planar";
import { cleanup } from "./cleanup";
import { curveNetwork } from "./curves";

export type Tuning = {
  rotation: number;
  aspect: number;
  variation: number;
  diagonal: number;
};
export type Candidate = { roads: Road[]; report: GenerationReport };
export function randomSource(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildHierarchy(
  project: Project,
  region: Region,
  config: Config,
  tune: Tuning,
): Candidate {
  const random = randomSource(config.seed),
    fixed = project.roads.filter(
      (r) => r.regionId !== region.id || r.source === "manual" || r.locked,
    );
  const scale =
    project.calibration.status === "confirmed"
      ? (project.calibration.selected?.spacing ?? 1)
      : 1;
  const spacing = config.spacing * scale,
    box = bounds(region.points),
    diagonal = Math.hypot(box.maxX - box.minX, box.maxY - box.minY);
  const source = roadLines(fixed, region.points),
    seedLines = source.filter((l) => l.road?.source === "manual");
  const report: GenerationReport = {
    version: "french-hierarchy-0.2",
    districts: [],
    metrics: {
      connectors: 0,
      localRoads: 0,
      blocks: 0,
      internalDeadEnds: 0,
      boundaryExits: 0,
      removed: 0,
      junctions: 0,
      disconnected: 0,
    },
    warnings: [],
    stages: [
      "保留人工主干道",
      "划分片区与密度",
      "连接主干道及跨片区道路",
      "细分内部支路与连续缓弯",
      "修复路口、断头及重复道路",
    ],
  };
  if (!seedLines.length) {
    report.warnings.push(
      "区域内没有可连接的人工地面主干道；桥梁与高架不作为自动接入口。",
    );
    return { roads: [], report };
  }
  // Fourth moment treats orthogonal street axes as one frame, regardless of the
  // direction in which a user drew a polyline. Diagonal main roads remain fixed.
  let cs = 0,
    sn = 0;
  for (const l of seedLines) {
    const weight = distance(l.a, l.b),
      a = Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x);
    cs += Math.cos(4 * a) * weight;
    sn += Math.sin(4 * a) * weight;
  }
  const base = Math.atan2(sn, cs) / 4;
  const macroArea = (spacing * 3.6) ** 2,
    planned: { points: Point[]; depth: number }[] = [];
  const mainFaces = arrange([
    ...boundaryLines(region.points),
    ...source,
  ]).faces.filter(
    (f) =>
      area(f) > spacing * spacing * 0.2 && contains(center(f), region.points),
  );
  let plans = (mainFaces.length ? mainFaces : [region.points]).map(
    (points) => ({ points, depth: 0 }),
  );
  const collectorPlans: { a: Point; b: Point }[] = [];
  // Plan virtual districts first; their shared divisions become connector streets.
  while (plans.length && planned.length + plans.length < 48) {
    const cell = plans.shift()!;
    if (area(cell.points) < macroArea || cell.depth >= 5) {
      planned.push(cell);
      continue;
    }
    const heading = base + (random() - 0.5) * tune.rotation * 0.5;
    const cutAngle =
      projectionSpan(cell.points, heading) >
      projectionSpan(cell.points, heading + Math.PI / 2)
        ? heading + Math.PI / 2
        : heading;
    const cut = splitPolygon(
      cell.points,
      cutAngle,
      0.43 + random() * 0.14,
      spacing * 0.24,
    );
    if (!cut || Math.min(area(cut.a), area(cut.b)) < macroArea * 0.13) {
      planned.push(cell);
      continue;
    }
    collectorPlans.push(cut.chord);
    plans.push(
      { points: cut.a, depth: cell.depth + 1 },
      { points: cut.b, depth: cell.depth + 1 },
    );
  }
  planned.push(...plans);
  const raw: Road[] = [],
    usedIds = new Set(fixed.map((r) => r.id));
  let serial = 0;
  const make = (
    a: Point,
    b: Point,
    role: "connector" | "local",
    districtId?: string,
  ): Road => {
    let id = `raw-${serial++}`;
    while (usedIds.has(id)) id += "x";
    usedIds.add(id);
    return {
      id,
      points: [a, b],
      source: "generated",
      locked: false,
      layer: "ground",
      regionId: region.id,
      level: role === "connector" ? 2 : 3,
      role,
      districtId,
    };
  };
  // Realize the planned borders as roads only on buildable land. Gaps caused by
  // water are never bridged; disconnected fragments are removed in cleanup.
  for (const l of collectorPlans)
    for (const piece of clip(l.a, l.b, region.points, project.masks))
      if (distance(piece.a, piece.b) > spacing * 0.5)
        raw.push(make(piece.a, piece.b, "connector"));
  // A small number of oblique avenues cross multiple districts, rather than a
  // radial star repeated at every growth node.
  if (tune.diagonal > 0 && diagonal > spacing * 7) {
    const count = Math.min(
        3,
        Math.max(
          1,
          Math.floor(
            (Math.sqrt(area(region.points)) / spacing / 9) * tune.diagonal,
          ),
        ),
      ),
      c = center(region.points);
    for (let i = 0; i < count; i++) {
      const angle = base + ((0.5 + random() * 0.35) * Math.PI) / 2,
        normal = { x: -Math.sin(angle), y: Math.cos(angle) },
        shift =
          (i - (count - 1) / 2) * spacing * 4 + (random() - 0.5) * spacing * 2;
      const midpoint = { x: c.x + normal.x * shift, y: c.y + normal.y * shift },
        a = {
          x: midpoint.x - Math.cos(angle) * diagonal,
          y: midpoint.y - Math.sin(angle) * diagonal,
        },
        b = {
          x: midpoint.x + Math.cos(angle) * diagonal,
          y: midpoint.y + Math.sin(angle) * diagonal,
        };
      for (const piece of clip(a, b, region.points, project.masks))
        if (distance(piece.a, piece.b) > spacing * 2)
          raw.push(make(piece.a, piece.b, "connector"));
    }
  }
  const faces = arrange([
    ...boundaryLines(region.points),
    ...source,
    ...roadLines(raw),
  ]).faces.filter(
    (f) =>
      area(f) > spacing ** 2 * 0.25 &&
      contains(center(f), region.points) &&
      !project.masks.some((m) => inside(center(f), m.points)),
  );
  const regionCenter = center(region.points),
    regularity = config.regularity / 100;
  report.districts = faces.map((points, i) => {
    const c = center(points),
      dx = (c.x - regionCenter.x) / Math.max(spacing, box.maxX - box.minX),
      dy = (c.y - regionCenter.y) / Math.max(spacing, box.maxY - box.minY);
    const density = Math.max(
      0.45,
      Math.min(
        1.55,
        1 +
          tune.variation * (0.4 - Math.hypot(dx, dy) * 1.5) +
          (random() - 0.5) * tune.variation,
      ),
    );
    // District frame follows nearby manual axes, then rotates modestly as a unit.
    let localC = 0,
      localS = 0;
    for (const l of seedLines) {
      const d = distance(c, nearest(c, l.a, l.b)),
        weight = distance(l.a, l.b) / (d + spacing) ** 2,
        a = Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x);
      localC += weight * Math.cos(a * 4);
      localS += weight * Math.sin(a * 4);
    }
    const localBase = Math.atan2(localS, localC) / 4;
    const heading =
      localBase + (random() - 0.5) * tune.rotation * (1.15 - 0.65 * regularity);
    const localSpacing =
      (spacing * Math.sqrt(65 / Math.max(10, config.density))) /
      Math.sqrt(density);
    return {
      id: `${region.id}-district-${i}`,
      points,
      heading,
      density: Number(density.toFixed(3)),
      spacing: localSpacing,
    };
  });
  type Cell = { points: Point[]; district: District; depth: number };
  const queue: Cell[] = report.districts.map((d) => ({
    points: d.points,
    district: d,
    depth: 0,
  }));
  let iterations = 0;
  while (queue.length && raw.length < 800 && iterations++ < 1800) {
    queue.sort(
      (a, b) =>
        area(b.points) / b.district.spacing ** 2 -
        area(a.points) / a.district.spacing ** 2,
    );
    const cell = queue.shift()!,
      d = cell.district,
      s = d.spacing,
      a = area(cell.points);
    if (
      a < s * s * tune.aspect ||
      cell.depth >= 9 ||
      (2 * a) / perimeter(cell.points) < s * 0.32
    )
      continue;
    const heading = d.heading,
      span = projectionSpan(cell.points, heading),
      cross = projectionSpan(cell.points, heading + Math.PI / 2);
    const cutAngle =
      span / tune.aspect > cross ? heading + Math.PI / 2 : heading;
    let accepted = false;
    const skew = (1 - regularity) * 0.14;
    for (const [offset, turn] of [
      [0.45 + random() * 0.1, 0],
      [0.4, skew],
      [0.6, -skew],
      [0.5, Math.PI / 2],
      [0.33, 0],
      [0.67, 0],
    ]) {
      const cut = splitPolygon(cell.points, cutAngle + turn, offset, s * 0.22);
      if (!cut) continue;
      if (
        Math.min(area(cut.a), area(cut.b)) < s * s * 0.24 ||
        Math.min(
          (2 * area(cut.a)) / perimeter(cut.a),
          (2 * area(cut.b)) / perimeter(cut.b),
        ) <
          s * 0.2
      )
        continue;
      if (!visible(cut.chord.a, cut.chord.b, region.points, project.masks))
        continue;
      if (distance(cut.chord.a, cut.chord.b) < s * 0.45) continue;
      raw.push(make(cut.chord.a, cut.chord.b, "local", d.id));
      queue.push(
        { points: cut.a, district: d, depth: cell.depth + 1 },
        { points: cut.b, district: d, depth: cell.depth + 1 },
      );
      accepted = true;
      break;
    }
    if (!accepted && a > s * s * 5 && project.masks.length)
      report.warnings.push(
        "部分街区受障碍约束未继续细分，未强行穿越水域或禁建区。",
      );
  }
  if (queue.length)
    report.warnings.push(
      "已达到单片区计算预算；可缩小区域或提高街区尺度后继续规划。",
    );
  const cleaned = cleanup(raw, fixed, region.points, project.masks, spacing);
  const requested = config.curvature ?? (config.style === "grid" ? 0 : 60);
  const curved = curveNetwork(
    cleaned.roads,
    fixed,
    report.districts,
    region.points,
    project.masks,
    spacing,
    requested,
    config.seed,
  );
  cleaned.roads = curved.roads;
  report.districts = curved.districts;
  report.curves = {
    requested,
    applied: curved.applied,
    curvedRoads: curved.curvedRoads,
    method: "共享低频缓弯场，固定主干道与边界，逐段验证拓扑和障碍",
  };
  if (curved.applied < requested)
    report.warnings.push(
      "为保护路口或避让障碍，已降低缓弯幅度；未强行弯曲受限道路。",
    );
  const occupied = new Set(fixed.map((r) => r.id));
  cleaned.roads.forEach((r, i) => {
    let id = `g2-${region.id}-${config.seed}-${i}`;
    while (occupied.has(id)) id += "-next";
    occupied.add(id);
    r.id = id;
  });
  report.metrics = cleaned.metrics;
  report.warnings = [...new Set(report.warnings)];
  if (!cleaned.roads.length)
    report.warnings.push(
      "当前范围或约束不足以形成有效支路，原有道路未被替换。",
    );
  return { roads: cleaned.roads, report };
}
