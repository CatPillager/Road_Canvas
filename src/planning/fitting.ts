import references from "../data/french-references.json";
import type { FitSignature, Point, Road } from "../model";
import { distance, inside, nearest } from "../geometry";
import { bounds, roadLines } from "./planar";

const fields = [
  "globalGrid",
  "localGrid",
  "axisVariation",
  "densityVariation",
] as const;
// Equal weight per city. Three Paris images must not outweigh all of Marseille.
export const referenceTarget: FitSignature = Object.fromEntries(
  fields.map((key) => [
    key,
    ["paris", "lyon", "marseille"].reduce((sum, city) => {
      const samples = references.samples.filter((s) => s.city === city);
      return (
        sum + samples.reduce((s, r) => s + r.signature[key], 0) / samples.length
      );
    }, 0) / 3,
  ]),
) as FitSignature;
export const referenceVersion = references.version;

export function rasterSignature(roads: Road[], poly: Point[]): FitSignature {
  const box = bounds(poly),
    w = 480,
    h = Math.max(
      80,
      Math.min(
        640,
        Math.round((w * (box.maxY - box.minY)) / (box.maxX - box.minX)),
      ),
    );
  const sx = (w - 1) / Math.max(1, box.maxX - box.minX),
    sy = (h - 1) / Math.max(1, box.maxY - box.minY),
    raster = new Float32Array(w * h);
  const lines = roadLines(roads, poly);
  // Distance-coverage raster avoids browser/antialias implementation differences.
  for (const line of lines) {
    const a = { x: (line.a.x - box.minX) * sx, y: (line.a.y - box.minY) * sy },
      b = { x: (line.b.x - box.minX) * sx, y: (line.b.y - box.minY) * sy };
    const width = Math.max(
      0.65,
      (line.road?.level === 1 ? 5 : line.road?.level === 2 ? 2.8 : 1.5) *
        Math.sqrt(sx * sy),
    );
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - width - 1)),
      x1 = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x) + width + 1)),
      y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - width - 1)),
      y1 = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y) + width + 1));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const p = { x, y },
          coverage = Math.max(
            0,
            Math.min(1, width / 2 + 0.5 - distance(p, nearest(p, a, b))),
          );
        if (coverage > raster[y * w + x]) raster[y * w + x] = coverage;
      }
  }
  const smooth = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          sum +=
            raster[
              Math.max(0, Math.min(h - 1, y + dy)) * w +
                Math.max(0, Math.min(w - 1, x + dx))
            ];
      smooth[y * w + x] = sum / 25;
    }
  const tiles = Array.from({ length: 24 }, () => ({
    c: 0,
    s: 0,
    total: 0,
    count: 0,
  }));
  let total = 0,
    c = 0,
    s = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const world = { x: box.minX + x / sx, y: box.minY + y / sy };
      if (!inside(world, poly)) continue;
      const dx = (smooth[y * w + x + 1] - smooth[y * w + x - 1]) / 2,
        dy = (smooth[(y + 1) * w + x] - smooth[(y - 1) * w + x]) / 2,
        weight = Math.hypot(dx, dy),
        theta = Math.atan2(dy, dx) + Math.PI / 2;
      const tile =
          tiles[
            Math.min(3, Math.floor((y / h) * 4)) * 6 +
              Math.min(5, Math.floor((x / w) * 6))
          ],
        co = weight * Math.cos(theta * 4),
        si = weight * Math.sin(theta * 4);
      tile.c += co;
      tile.s += si;
      tile.total += weight;
      tile.count++;
      total += weight;
      c += co;
      s += si;
    }
  const accepted = tiles.filter((t) => t.total > 1 && t.count > 20);
  if (!total || !accepted.length)
    return {
      globalGrid: 0,
      localGrid: 0,
      axisVariation: 0,
      densityVariation: 0,
    };
  const density = accepted.map((t) => t.total / t.count),
    mean = density.reduce((a, b) => a + b, 0) / density.length;
  return {
    globalGrid: Math.hypot(c, s) / total,
    localGrid:
      accepted.reduce((sum, t) => sum + Math.hypot(t.c, t.s) / t.total, 0) /
      accepted.length,
    axisVariation:
      1 -
      Math.hypot(
        accepted.reduce(
          (sum, t) => sum + t.c / Math.max(1e-8, Math.hypot(t.c, t.s)),
          0,
        ),
        accepted.reduce(
          (sum, t) => sum + t.s / Math.max(1e-8, Math.hypot(t.c, t.s)),
          0,
        ),
      ) /
        accepted.length,
    densityVariation:
      Math.sqrt(
        density.reduce((sum, d) => sum + (d - mean) ** 2, 0) / density.length,
      ) / Math.max(1e-8, mean),
  };
}
export function fitLoss(signature: FitSignature) {
  // A bounded, soft style objective, not a probability or a percent likeness.
  // Pixel proxies cannot justify junction targets; topology stays a hard rule.
  const scales: FitSignature = {
    globalGrid: 0.25,
    localGrid: 0.25,
    axisVariation: 0.35,
    densityVariation: 0.3,
  };
  return fields.reduce((loss, key) => {
    const error = (signature[key] - referenceTarget[key]) / scales[key];
    return loss + Math.log1p(error * error);
  }, 0);
}
