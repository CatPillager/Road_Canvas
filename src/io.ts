import type { Graph, Project } from "./model";
import { validPolygon } from "./geometry";
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
export function svgString(p: Project, background: boolean) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${p.width}" height="${p.height}" viewBox="0 0 ${p.width} ${p.height}"><rect width="100%" height="100%" fill="white"/>${background && p.background ? `<image width="${p.width}" height="${p.height}" href="${esc(p.background.data)}"/>` : ""}${p.masks
    .filter((m) => m.kind === "water")
    .map(
      (m) =>
        `<polygon points="${m.points.map((q) => `${q.x},${q.y}`).join(" ")}" fill="#a8cce0"/>`,
    )
    .join(
      "",
    )}${p.roads.map((r) => `<polyline points="${r.points.map((q) => `${q.x},${q.y}`).join(" ")}" fill="none" stroke="#202d28" stroke-width="${r.level === 1 ? 5 : r.level === 2 ? 2.8 : 1.5}" stroke-linejoin="round" stroke-linecap="round" ${r.layer === "elevated" ? 'stroke-dasharray="10 5"' : ""}/>`).join("")}</svg>`;
}
export async function exportProject(
  p: Project,
  graph: Graph,
  format: "json" | "svg" | "png",
  background: boolean,
) {
  const name = p.name.replace(/[<>:"/\\|?*]/g, "_") || "road-canvas";
  if (format === "json") {
    download(
      new Blob([JSON.stringify({ ...p, graph }, null, 2)], {
        type: "application/json",
      }),
      `${name}.json`,
    );
    return;
  }
  const svg = svgString(p, background);
  if (format === "svg") {
    download(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`);
    return;
  }
  const img = new Image(),
    url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = p.width;
    c.height = p.height;
    c.getContext("2d")!.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      c.toBlob(resolve, "image/png"),
    );
    if (!blob) throw Error("图片导出失败");
    download(blob, `${name}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function readBackground(file: File) {
  if (!/\.(png|jpe?g)$/i.test(file.name))
    throw Error("请选择 PNG 或 JPG 地形图");
  if (file.size > 24 * 1024 * 1024) throw Error("Demo 支持 24 MB 以内的底图");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = data;
  await image.decode();
  if (image.naturalWidth > 8192 || image.naturalHeight > 8192)
    throw Error("Demo 底图每边最多 8192 像素，请先裁切");
  return {
    id: crypto.randomUUID(),
    name: file.name,
    data,
    width: image.naturalWidth,
    height: image.naturalHeight,
  };
}
export async function imagePixels(p: Project) {
  if (!p.background) throw Error("请先导入地形底图");
  const image = new Image();
  image.src = p.background.data;
  await image.decode();
  const c = document.createElement("canvas");
  c.width = image.width;
  c.height = image.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  return {
    width: c.width,
    height: c.height,
    data: ctx.getImageData(0, 0, c.width, c.height).data,
  };
}
export function validateProject(input: unknown): Project {
  if (!input || typeof input !== "object") throw Error("不是有效的项目文件");
  const p = input as Project;
  const number = (v: unknown) => typeof v === "number" && Number.isFinite(v),
    point = (v: any) =>
      v &&
      number(v.x) &&
      number(v.y) &&
      Math.abs(v.x) < 1e7 &&
      Math.abs(v.y) < 1e7;
  const poly = (v: any, min: number) =>
    Array.isArray(v) &&
    v.length >= min &&
    v.length <= 5000 &&
    v.every(point) &&
    (min < 3 || validPolygon(v));
  if (
    p.schemaVersion !== 1 ||
    typeof p.id !== "string" ||
    typeof p.name !== "string" ||
    !number(p.revision) ||
    !number(p.width) ||
    !number(p.height) ||
    p.width < 1 ||
    p.height < 1 ||
    p.width > 8192 ||
    p.height > 8192
  )
    throw Error("不支持的项目版本或尺寸");
  if (
    !Array.isArray(p.roads) ||
    p.roads.length > 3000 ||
    !p.roads.every(
      (r) =>
        typeof r.id === "string" &&
        poly(r.points, 2) &&
        ["ground", "elevated"].includes(r.layer) &&
        ["manual", "generated"].includes(r.source) &&
        [1, 2, 3].includes(r.level) &&
        (r.role === undefined || ["connector", "local"].includes(r.role)) &&
        (r.districtId === undefined || typeof r.districtId === "string") &&
        typeof r.locked === "boolean",
    )
  )
    throw Error("道路数据无效");
  if (
    !Array.isArray(p.regions) ||
    p.regions.length > 100 ||
    !p.regions.every(
      (r) =>
        typeof r.id === "string" &&
        poly(r.points, 3) &&
        r.config &&
        number(r.config.spacing) &&
        r.config.spacing >= 16 &&
        r.config.spacing <= 240 &&
        number(r.config.density) &&
        r.config.density >= 10 &&
        r.config.density <= 100 &&
        number(r.config.regularity) &&
        r.config.regularity >= 0 &&
        r.config.regularity <= 100 &&
        number(r.config.seed) &&
        (r.config.style === undefined ||
          ["french", "mixed", "organic", "grid"].includes(r.config.style)) &&
        (r.config.fit === undefined || typeof r.config.fit === "boolean") &&
        (r.config.curvature === undefined ||
          (number(r.config.curvature) &&
            r.config.curvature >= 0 &&
            r.config.curvature <= 100)),
    )
  )
    throw Error("生成区域数据无效");
  for (const region of p.regions)
    if (region.analysis) {
      const a = region.analysis;
      if (
        typeof a.version !== "string" ||
        !Array.isArray(a.districts) ||
        a.districts.length > 200 ||
        !a.districts.every(
          (d) =>
            typeof d.id === "string" &&
            poly(d.points, 3) &&
            number(d.heading) &&
            number(d.density) &&
            d.density > 0 &&
            number(d.spacing) &&
            d.spacing > 0,
        ) ||
        !Array.isArray(a.stages) ||
        a.stages.length > 20 ||
        !a.stages.every((s) => typeof s === "string") ||
        !Array.isArray(a.warnings) ||
        a.warnings.length > 100 ||
        !a.warnings.every((s) => typeof s === "string") ||
        !a.metrics ||
        ![
          "connectors",
          "localRoads",
          "blocks",
          "internalDeadEnds",
          "boundaryExits",
          "removed",
          "junctions",
          "disconnected",
        ].every((k) =>
          number((a.metrics as unknown as Record<string, unknown>)[k]),
        )
      )
        throw Error("分层规划报告数据无效");
      const sig = (s: unknown) =>
        s &&
        typeof s === "object" &&
        ["globalGrid", "localGrid", "axisVariation", "densityVariation"].every(
          (k) => number((s as Record<string, unknown>)[k]),
        );
      if (
        a.fit &&
        (!number(a.fit.baselineLoss) ||
          !number(a.fit.selectedLoss) ||
          !number(a.fit.candidates) ||
          !sig(a.fit.signature) ||
          !sig(a.fit.target))
      )
        throw Error("拟合数据无效");
      if (
        a.curves &&
        (!number(a.curves.requested) ||
          !number(a.curves.applied) ||
          !number(a.curves.curvedRoads))
      )
        throw Error("曲线数据无效");
    }
  if (
    !Array.isArray(p.masks) ||
    p.masks.length > 10000 ||
    !p.masks.every(
      (m) =>
        typeof m.id === "string" &&
        ["water", "noBuild"].includes(m.kind) &&
        poly(m.points, 3),
    )
  )
    throw Error("遮罩数据无效");
  const candidate = (c: any) =>
    c &&
    number(c.spacing) &&
    c.spacing > 0 &&
    number(c.offsetX) &&
    number(c.offsetY) &&
    number(c.score);
  if (
    !p.calibration ||
    !["uncalibrated", "pending", "confirmed"].includes(p.calibration.status) ||
    !Array.isArray(p.calibration.candidates) ||
    !p.calibration.candidates.every(candidate) ||
    (p.calibration.selected && !candidate(p.calibration.selected)) ||
    (p.calibration.status === "confirmed" && !p.calibration.selected)
  )
    throw Error("校准数据无效");
  if (
    p.background &&
    (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=\r\n]+$/.test(
      p.background.data,
    ) ||
      p.background.width !== p.width ||
      p.background.height !== p.height)
  )
    throw Error("底图格式或尺寸无效");
  const ids = [...p.roads, ...p.regions, ...p.masks].map((v) => v.id);
  if (new Set(ids).size !== ids.length) throw Error("项目存在重复 ID");
  return structuredClone(p);
}
