import type { Mask, ScaleCandidate } from "./model";
export type Pixels = { width: number; height: number; data: Uint8ClampedArray };
export function detectScale({ width, height, data }: Pixels): {
  candidates: ScaleCandidate[];
  message: string;
} {
  // Work at original pixel resolution. Several disjoint bands must agree.
  const profiles: Array<{ x: Float64Array; y: Float64Array }> = [];
  const delta = (a: number, b: number) =>
    Math.abs(data[a] - data[b]) +
    Math.abs(data[a + 1] - data[b + 1]) +
    Math.abs(data[a + 2] - data[b + 2]);
  for (let band = 0; band < 3; band++) {
    const x = new Float64Array(width),
      y = new Float64Array(height);
    const y0 = Math.floor((height * band) / 3),
      y1 = Math.floor((height * (band + 1)) / 3),
      x0 = Math.floor((width * band) / 3),
      x1 = Math.floor((width * (band + 1)) / 3);
    for (
      let row = y0 + 1;
      row < y1;
      row += Math.max(1, Math.floor(height / 180))
    )
      for (let col = 1; col < width; col++) {
        const v = delta((row * width + col) * 4, (row * width + col - 1) * 4);
        if (v > 45) x[col] += Math.min(v, 300);
      }
    for (
      let col = x0 + 1;
      col < x1;
      col += Math.max(1, Math.floor(width / 180))
    )
      for (let row = 1; row < height; row++) {
        const v = delta((row * width + col) * 4, ((row - 1) * width + col) * 4);
        if (v > 45) y[row] += Math.min(v, 300);
      }
    profiles.push({ x, y });
  }
  const score = (p: Float64Array, spacing: number) => {
    // Integer pixel positions only visit integer phases for integer spacing.
    // Counting unreachable half-pixel bins would create false periodicity.
    const bins = new Float64Array(
      Number.isInteger(spacing) ? spacing : Math.ceil(spacing * 2),
    );
    let total = 0;
    for (let i = 0; i < p.length; i++) {
      bins[Math.round(((i % spacing) / spacing) * bins.length) % bins.length] +=
        p[i];
      total += p[i];
    }
    let max = 0,
      index = 0;
    bins.forEach((v, i) => {
      if (v > max) {
        max = v;
        index = i;
      }
    });
    return {
      score: total
        ? Math.max(0, (max / total - 1 / bins.length) / (1 - 1 / bins.length))
        : 0,
      offset: (index * spacing) / bins.length,
    };
  };
  const candidates: ScaleCandidate[] = [];
  for (let spacing = 2; spacing <= 64; spacing += 0.5) {
    const xs = profiles.map((p) => score(p.x, spacing)),
      ys = profiles.map((p) => score(p.y, spacing));
    const confidence = Math.min(
      ...xs.map((p) => p.score),
      ...ys.map((p) => p.score),
    );
    const phasesAgree = (scores: { offset: number }[]) =>
      scores.every((s) => {
        const delta = Math.abs(s.offset - scores[0].offset);
        return Math.min(delta, spacing - delta) <= 0.75;
      });
    if (confidence > 0.18 && phasesAgree(xs) && phasesAgree(ys))
      candidates.push({
        spacing,
        offsetX: xs[0].offset,
        offsetY: ys[0].offset,
        score: Math.round(confidence * 100),
      });
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates
    .filter(
      (c, i) =>
        !candidates
          .slice(0, i)
          .some((p) => Math.abs(c.spacing - p.spacing) < 1),
    )
    .slice(0, 3);
  return {
    candidates: chosen,
    message: chosen.length
      ? "找到候选网格。评分尚未用真实地图校准，请叠加检查后确认；可能存在倍数歧义。"
      : "未发现足够稳定的方块边界，保持未校准。可尝试导出更清晰的地图。",
  };
}
export function detectWater({ width, height, data }: Pixels): {
  masks: Mask[];
  message: string;
} {
  // Conservative blue-colour mask. Rectangular runs remain editable/deletable.
  const step = Math.max(8, Math.ceil(Math.max(width, height) / 96)),
    masks: Mask[] = [];
  const blue = (x: number, y: number) => {
    const i = (y * width + x) * 4,
      r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    return data[i + 3] > 200 && b > r * 1.18 && b > g * 1.04 && b > 75;
  };
  for (let y = 0; y < height; y += step) {
    let start = -1;
    for (let x = 0; x <= width; x += step) {
      let hits = 0,
        total = 0;
      if (x < width)
        for (
          let dy = 0;
          dy < step && y + dy < height;
          dy += Math.max(1, Math.floor(step / 4))
        )
          for (
            let dx = 0;
            dx < step && x + dx < width;
            dx += Math.max(1, Math.floor(step / 4))
          ) {
            total++;
            if (blue(x + dx, y + dy)) hits++;
          }
      const wet = total > 0 && hits / total > 0.7;
      if (wet && start < 0) start = x;
      if ((!wet || x + step >= width) && start >= 0) {
        const right = wet ? Math.min(width, x + step) : Math.min(width, x);
        masks.push({
          id: `auto-water-${y}-${start}`,
          kind: "water",
          automatic: true,
          points: [
            { x: start, y },
            { x: right, y },
            { x: right, y: Math.min(height, y + step) },
            { x: start, y: Math.min(height, y + step) },
          ],
        });
        start = -1;
      }
    }
  }
  return {
    masks,
    message: `已标记 ${masks.length} 个候选水域带。仅适用于蓝色水域地图，请检查边界并修正。`,
  };
}
