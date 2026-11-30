import type { Config, Point, Project, Region, Road } from "./model";
import {
  blocked,
  distance,
  inside,
  intersection,
  lerp,
  nearest,
  segments,
} from "./geometry";
export function generate(
  project: Project,
  region: Region,
  config: Config,
): { roads: Road[]; message: string } {
  let state = config.seed >>> 0;
  const random = () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const fixed = project.roads.filter(
      (r) => r.regionId !== region.id || r.source === "manual" || r.locked,
    ),
    ground = fixed.filter((r) => r.layer === "ground");
  const anchors = segments(ground).filter(
    (s) =>
      inside(lerp(s.a, s.b, 0.5), region.points) ||
      inside(s.a, region.points) ||
      inside(s.b, region.points) ||
      region.points.some((p, i) =>
        intersection(
          s.a,
          s.b,
          p,
          region.points[(i + 1) % region.points.length],
        ),
      ),
  );
  if (!anchors.length)
    return {
      roads: [],
      message: "区域内没有可连接的地面道路。请先画一条穿过区域的主干道。",
    };
  const spacing =
      config.spacing *
      (project.calibration.status === "confirmed"
        ? (project.calibration.selected?.spacing ?? 1)
        : 1),
    generated: Road[] = [],
    occupied = segments(ground);
  const queue: { p: Point; angle: number; depth: number }[] = [];
  anchors.forEach((s) => {
    const len = distance(s.a, s.b),
      angle = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
    for (
      let d = spacing * 0.7;
      d < len && queue.length < 2000;
      d += spacing * (0.9 + random() * 0.2)
    ) {
      const p = lerp(s.a, s.b, d / len);
      if (inside(p, region.points))
        for (const sign of [-1, 1])
          queue.push({ p, angle: angle + (sign * Math.PI) / 2, depth: 0 });
    }
  });
  const area = Math.abs(
    region.points.reduce((sum, p, i) => {
      const q = region.points[(i + 1) % region.points.length];
      return sum + p.x * q.y - q.x * p.y;
    }, 0) / 2,
  );
  const budget = Math.max(
    5,
    Math.min(
      650,
      Math.floor((area / spacing ** 2) * (config.density / 100) * 2.4),
    ),
  );
  let cursor = 0,
    iterations = 0;
  while (
    cursor < queue.length &&
    generated.length < budget &&
    iterations++ < 4000
  ) {
    const item = queue[cursor++],
      jitter = (1 - config.regularity / 100) * 0.42;
    const angle = item.angle + (random() - 0.5) * jitter,
      length = spacing * (0.85 + random() * 0.3);
    const target = {
      x: item.p.x + Math.cos(angle) * length,
      y: item.p.y + Math.sin(angle) * length,
    };
    let end = target;
    let joined = false,
      nearestT = Infinity;
    for (const s of occupied) {
      const h = intersection(item.p, target, s.a, s.b);
      if (h && h.t > 0.045 && h.t < nearestT) {
        nearestT = h.t;
        end = h.point;
        joined = true;
      }
    }
    if (!joined) {
      let best = spacing * 0.22;
      for (const s of occupied) {
        const q = nearest(end, s.a, s.b),
          d = distance(end, q);
        if (d < best && distance(item.p, q) > spacing * 0.5) {
          best = d;
          end = q;
          joined = true;
        }
      }
    }
    if (
      distance(item.p, end) < spacing * 0.4 ||
      blocked(item.p, end, region.points, project.masks)
    )
      continue;
    if (
      occupied.some(
        (s) =>
          (distance(item.p, s.a) < 1 && distance(end, s.b) < spacing * 0.2) ||
          (distance(item.p, s.b) < 1 && distance(end, s.a) < spacing * 0.2),
      )
    )
      continue;
    const mid = lerp(item.p, end, 0.5);
    if (
      occupied.some(
        (s) => distance(mid, nearest(mid, s.a, s.b)) < spacing * 0.18,
      )
    )
      continue;
    let id = `g-${region.id}-${config.seed}-${generated.length}`;
    while (fixed.some((r) => r.id === id)) id += "-next";
    const road: Road = {
      id,
      points: [item.p, end],
      layer: "ground",
      source: "generated",
      regionId: region.id,
      locked: false,
      level: item.depth < 1 ? 2 : 3,
    };
    generated.push(road);
    occupied.push({ a: item.p, b: end, road });
    if (!joined && item.depth < 24) {
      queue.push({ p: end, angle, depth: item.depth + 1 });
      for (const turn of [-1, 1])
        if (random() < 0.36 + config.density / 180)
          queue.push({
            p: end,
            angle: angle + (turn * Math.PI) / 2,
            depth: item.depth + 1,
          });
    }
  }
  return {
    roads: generated,
    message: `已生成 ${generated.length} 段支路 · 人工道路保持不变${generated.length === budget ? " · 已达到密度预算" : ""}`,
  };
}
