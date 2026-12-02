import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  MousePointer2,
  Hand,
  Route,
  Spline,
  Pentagon,
  Waves,
  Ban,
  Upload,
  Download,
  Undo2,
  Redo2,
  Plus,
  Minus,
  Maximize,
  Layers,
  ChevronDown,
  ArrowUpRight,
  X,
  Check,
  Trash2,
  LockKeyhole,
  LockKeyholeOpen,
  ScanLine,
  FolderOpen,
  Map,
  Grid2X2,
  CircleHelp,
  Sparkles,
  GitBranch,
  MapPin,
  LoaderCircle,
} from "lucide-react";
import { bus } from "./events";
import { store } from "./controller";
import { defaults } from "./model";
import type { Config, Point } from "./model";
import { buildGraph, distance, nearest, segments } from "./geometry";

type Tool =
  "select" | "pan" | "road" | "bridge" | "region" | "water" | "noBuild";
const tools = [
  { id: "select", icon: MousePointer2, label: "选择 / 编辑", key: "V" },
  { id: "pan", icon: Hand, label: "平移画布", key: "H" },
  { id: "road", icon: Route, label: "绘制主干道", key: "P" },
  { id: "bridge", icon: Spline, label: "桥梁 / 高架", key: "B" },
  { id: "region", icon: Pentagon, label: "生成区域", key: "R" },
  { id: "water", icon: Waves, label: "水域遮罩", key: "W" },
  { id: "noBuild", icon: Ban, label: "禁建区域", key: "N" },
] as const;
const hints: Record<Tool, string> = {
  select: "点击选择对象 · 解锁后拖动节点 · Delete 删除",
  pan: "拖动画布 · 滚轮缩放 · 空格临时平移",
  road: "逐点绘制地面主干道 · Enter 或双击完成 · Esc 取消",
  bridge: "逐点绘制架空道路 · 与地面道路交叉不自动相连",
  region: "圈选支路生成范围 · 至少三个点 · Enter 完成",
  water: "圈选水域 · 自动支路将避开此区域",
  noBuild: "圈选禁建区域 · 自动支路将避开此区域",
};
export default function App() {
  const {
    project: p,
    busy,
    notice,
    undo,
    redo,
    activeRegion,
  } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [tool, setTool] = useState<Tool>("select"),
    [draft, setDraft] = useState<Point[]>([]),
    [hover, setHover] = useState<Point | null>(null),
    [selected, setSelected] = useState<string | null>(null);
  const [regionId, setRegionId] = useState<string | null>(null),
    [config, setConfig] = useState<Config>(defaults),
    [grid, setGrid] = useState(true),
    [showBackground, setShowBackground] = useState(true),
    [showConstraints, setShowConstraints] = useState(true);
  const [help, setHelp] = useState(false),
    [exportOpen, setExportOpen] = useState(false),
    [includeBackground, setIncludeBackground] = useState(true),
    [layerOpen, setLayerOpen] = useState(true);
  const [showDistricts, setShowDistricts] = useState(false);
  const [roadLayer, setRoadLayer] = useState<"all" | "connector" | "local">(
    "all",
  );
  const [size, setSize] = useState({ width: 1000, height: 720 }),
    [view, setView] = useState({ x: -100, y: -100, width: 1800, height: 1400 });
  const [dragPreview, setDragPreview] = useState<{
    id: string;
    index: number;
    p: Point;
  } | null>(null);
  const wrap = useRef<HTMLDivElement>(null),
    svg = useRef<SVGSVGElement>(null),
    imageInput = useRef<HTMLInputElement>(null),
    projectInput = useRef<HTMLInputElement>(null);
  const gesture = useRef<{
      kind: "pan" | "node";
      x: number;
      y: number;
      view: typeof view;
      id?: string;
      index?: number;
      moved: boolean;
    } | null>(null),
    space = useRef(false);
  const graph = useMemo(() => buildGraph(p.roads), [p.roads]);
  const currentRegion =
    p.regions.find((r) => r.id === regionId) ??
    p.regions.find((r) => r.id === activeRegion) ??
    p.regions[0];
  useEffect(() => {
    if (currentRegion) setConfig({ ...defaults, ...currentRegion.config });
  }, [p.id, currentRegion?.id]);
  const road = p.roads.find((r) => r.id === selected);
  const zoom = size.width / view.width;
  const unit = p.calibration.status === "confirmed" ? "方块" : "项目单位";
  const changeTool = (t: Tool) => {
    setTool(t);
    setDraft([]);
    setSelected(null);
  };
  const fit = () => {
    const pad = 70,
      ratio = size.width / size.height;
    let w = p.width + pad * 2,
      h = p.height + pad * 2;
    if (w / h < ratio) w = h * ratio;
    else h = w / ratio;
    setView({
      x: (p.width - w) / 2,
      y: (p.height - h) / 2,
      width: w,
      height: h,
    });
  };
  useEffect(() => {
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ width: r.width, height: r.height });
    });
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    fit();
    setDraft([]);
    setSelected(null);
    setRegionId(null);
  }, [p.id, size.width, size.height]);
  useEffect(() => {
    if (activeRegion) setRegionId(activeRegion);
  }, [activeRegion]);
  const point = (e: { clientX: number; clientY: number }): Point => {
    const rect = svg.current!.getBoundingClientRect();
    return {
      x: view.x + ((e.clientX - rect.left) / rect.width) * view.width,
      y: view.y + ((e.clientY - rect.top) / rect.height) * view.height,
    };
  };
  const snap = (q: Point) => {
    if (tool !== "road") return q;
    let best = q,
      d = 12 / zoom;
    for (const s of segments(p.roads.filter((r) => r.layer === "ground"))) {
      const candidate = nearest(q, s.a, s.b),
        dist = distance(q, candidate);
      if (dist < d) {
        best = candidate;
        d = dist;
      }
    }
    return best;
  };
  function finish() {
    const min = tool === "road" || tool === "bridge" ? 2 : 3;
    const pts = draft.filter((q, i) => !i || distance(q, draft[i - 1]) > 0.5);
    if (pts.length < min) {
      bus.emit("operation.failed", { message: `至少需要 ${min} 个不同的点。` });
      return;
    }
    if (tool === "road" || tool === "bridge")
      bus.emit("road.add", {
        points: pts,
        layer: tool === "bridge" ? "elevated" : "ground",
      });
    else if (tool === "region") bus.emit("region.add", { points: pts, config });
    else if (tool === "water" || tool === "noBuild")
      bus.emit("mask.add", { points: pts, kind: tool });
    setDraft([]);
  }
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;
      if (e.code === "Space") {
        space.current = true;
        e.preventDefault();
      }
      if (e.key === "Escape") {
        setDraft([]);
        setSelected(null);
        setHelp(false);
        setExportOpen(false);
      }
      if (e.key === "Enter" && draft.length) finish();
      if (e.key === "Delete" && selected) {
        bus.emit("item.delete", { id: selected });
        setSelected(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        bus.emit(e.shiftKey ? "history.redo" : "history.undo", undefined);
      }
      if (!e.ctrlKey && !e.metaKey) {
        const t = tools.find((t) => t.key === e.key.toUpperCase());
        if (t) changeTool(t.id);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") space.current = false;
    };
    const blur = () => {
      space.current = false;
      gesture.current = null;
      setDragPreview(null);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [draft, tool, selected, config]);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(),
        fx = (e.clientX - r.left) / r.width,
        fy = (e.clientY - r.top) / r.height,
        factor = Math.exp(Math.max(-0.4, Math.min(0.4, e.deltaY * 0.0015)));
      setView((v) => {
        const w = Math.max(60, Math.min(40000, v.width * factor)),
          h = (w * r.height) / r.width;
        return {
          x: v.x + fx * (v.width - w),
          y: v.y + fy * (v.height - h),
          width: w,
          height: h,
        };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const zoomBy = (factor: number) =>
    setView((v) => ({
      x: v.x + (v.width * (1 - factor)) / 2,
      y: v.y + (v.height * (1 - factor)) / 2,
      width: v.width * factor,
      height: v.height * factor,
    }));
  const pointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button === 1 || tool === "pan" || space.current) {
      e.preventDefault();
      gesture.current = {
        kind: "pan",
        x: e.clientX,
        y: e.clientY,
        view: { ...view },
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };
  const pointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const q = point(e);
    setHover(q);
    const g = gesture.current;
    if (!g) return;
    g.moved ||= Math.hypot(e.clientX - g.x, e.clientY - g.y) > 3;
    if (g.kind === "pan") {
      setView({
        ...g.view,
        x: g.view.x - ((e.clientX - g.x) / size.width) * g.view.width,
        y: g.view.y - ((e.clientY - g.y) / size.height) * g.view.height,
      });
    } else setDragPreview({ id: g.id!, index: g.index!, p: q });
  };
  const pointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (g) {
      if (g.kind === "node" && g.moved)
        bus.emit("road.move", { id: g.id!, index: g.index!, point: point(e) });
      setDragPreview(null);
      return;
    }
    if (tool === "select" || tool === "pan" || e.button !== 0 || e.detail > 1)
      return;
    const q = snap(point(e));
    if (q.x < 0 || q.y < 0 || q.x > p.width || q.y > p.height) return;
    setDraft((d) => [...d, q]);
  };
  const clearSelection = () => {
    if (tool === "select") setSelected(null);
  };
  const path = (pts: Point[]) => pts.map((q) => `${q.x},${q.y}`).join(" ");
  const candidate = p.calibration.selected;
  const gridStep = candidate ? candidate.spacing : config.spacing;
  const gridVisible = gridStep * zoom >= 5;
  const applyPreset = (name: string) =>
    setConfig((c) => ({
      ...c,
      ...(name === "organic"
        ? {
            style: "organic" as const,
            regularity: 35,
            spacing: 80,
            curvature: 75,
          }
        : name === "grid"
          ? {
              style: "grid" as const,
              regularity: 98,
              spacing: 110,
              curvature: 0,
            }
          : name === "french"
            ? {
                style: "french" as const,
                fit: true,
                regularity: 70,
                spacing: 96,
                curvature: 60,
              }
            : {
                style: "mixed" as const,
                regularity: 70,
                spacing: 96,
                curvature: 45,
              }),
    }));
  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#" onClick={(e) => e.preventDefault()}>
          <span className="brand-mark">
            <GitBranch size={24} />
          </span>
          <span>
            ROAD CANVAS<small>为下一座城市，画下第一条路。</small>
          </span>
        </a>
        <div className="project-title">
          <span className="save-dot" />
          <input
            aria-label="项目名称"
            key={p.id}
            defaultValue={p.name}
            onBlur={(e) => bus.emit("project.rename", { name: e.target.value })}
          />
          <span className="badge">DEMO 0.2</span>
        </div>
        <div className="header-actions">
          <button
            onClick={() => setHelp(true)}
            className="icon-button"
            aria-label="使用指南"
          >
            <CircleHelp size={19} />
          </button>
          <button onClick={() => projectInput.current?.click()}>
            <FolderOpen size={16} />
            打开项目
          </button>
          <button
            onClick={() =>
              bus.emit("export.requested", {
                format: "json",
                includeBackground: true,
              })
            }
          >
            保存项目
          </button>
          <div className="export-wrap">
            <button
              className="primary"
              onClick={() => setExportOpen(!exportOpen)}
            >
              <Download size={16} />
              导出
              <ChevronDown size={14} />
            </button>
            {exportOpen && (
              <div className="export-menu">
                <strong>导出城市规划</strong>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={includeBackground}
                    onChange={(e) => setIncludeBackground(e.target.checked)}
                  />
                  包含地形底图
                </label>
                {(["png", "svg", "json"] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => {
                      bus.emit("export.requested", {
                        format: f,
                        includeBackground,
                      });
                      setExportOpen(false);
                    }}
                  >
                    {f.toUpperCase()}
                    <span>
                      {f === "json"
                        ? "可编辑项目"
                        : f === "svg"
                          ? "矢量线稿"
                          : "高清参考图"}
                    </span>
                    <ArrowUpRight size={15} />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>
      <div className="workspace">
        <aside className="sidebar">
          <div className="side-heading">
            <span>规划工作台</span>
            <span className="micro">WORKSPACE</span>
          </div>
          <section>
            <div className="section-title">
              <h2>
                01 <span>画布与地形</span>
              </h2>
              <Map size={16} />
            </div>
            <button
              className="upload-card"
              onClick={() => imageInput.current?.click()}
            >
              <span className="upload-icon">
                <Upload size={20} />
              </span>
              <span>
                <strong>
                  {p.background ? "更换地形底图" : "导入 Minecraft 地形图"}
                </strong>
                <small>
                  {p.background
                    ? p.background.name
                    : "PNG / JPG · 本地处理，不上传"}
                </small>
              </span>
              <Plus size={16} />
            </button>
            <button
              className="text-button"
              onClick={() => bus.emit("project.new", undefined)}
            >
              <Plus size={13} />
              新建空白规划
            </button>
            {p.background && (
              <div className="recognition">
                <div className="label-row">
                  <span>方块比例尺</span>
                  <span className="tag">
                    {p.calibration.status === "confirmed" ? "已确认" : "实验性"}
                  </span>
                </div>
                <button
                  className="outline full"
                  disabled={busy}
                  onClick={() =>
                    bus.emit("recognition.requested", { kind: "scale" })
                  }
                >
                  <ScanLine size={15} />
                  识别方块网格
                </button>
                {p.calibration.candidates.map((c, i) => (
                  <button
                    className={`candidate ${candidate?.spacing === c.spacing ? "active" : ""}`}
                    key={c.spacing}
                    onClick={() => {
                      bus.emit("scale.preview", { candidate: c });
                      setGrid(true);
                    }}
                  >
                    <Grid2X2 size={13} />
                    {c.spacing} px / 方块 <small>候选 {i + 1}</small>
                  </button>
                ))}
                {candidate && p.calibration.status === "pending" && (
                  <button
                    className="text-button"
                    onClick={() => bus.emit("scale.confirm", undefined)}
                  >
                    <Check size={13} />
                    确认当前网格
                  </button>
                )}
                <p className="muted">
                  {p.calibration.status === "confirmed"
                    ? "已确认距离尺度，未定位世界坐标原点。"
                    : "未校准时使用项目单位，不推测真实方块数。"}
                </p>
              </div>
            )}
          </section>
          <section>
            <div className="section-title">
              <h2>
                02 <span>支路生成</span>
              </h2>
              <Sparkles size={16} />
            </div>
            <label className="field-label" htmlFor="region-select">
              生成范围
            </label>
            <select
              id="region-select"
              value={currentRegion?.id ?? ""}
              onChange={(e) => {
                setRegionId(e.target.value);
                const r = p.regions.find((r) => r.id === e.target.value);
                if (r) setConfig(r.config);
              }}
            >
              <option value="" disabled>
                先用区域工具圈选范围
              </option>
              {p.regions.map((r, i) => (
                <option key={r.id} value={r.id}>
                  片区 {String(i + 1).padStart(2, "0")}
                </option>
              ))}
            </select>
            <label className="field-label" htmlFor="style-select">
              形态预设
            </label>
            <select
              id="style-select"
              value={config.style ?? "french"}
              onChange={(e) => applyPreset(e.target.value)}
            >
              <option value="french">法式规划 · 多片区分层拟合</option>
              <option value="mixed">混合街区 · 局部有序</option>
              <option value="organic">有机生长 · 方向自由</option>
              <option value="grid">规则网格 · 正交倾向</option>
            </select>
            {(config.style ?? "french") === "french" && (
              <label className="check-row fit-check">
                <input
                  type="checkbox"
                  checked={config.fit !== false}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, fit: e.target.checked }))
                  }
                />
                使用六张参考图比较生成候选
              </label>
            )}
            <div className="sliders">
              {(
                [
                  {
                    key: "spacing",
                    label: "目标街区尺度",
                    min: 32,
                    max: 200,
                    step: 4,
                    unit,
                  },
                  {
                    key: "density",
                    label: "支路覆盖程度",
                    min: 10,
                    max: 100,
                    step: 5,
                    unit: "%",
                  },
                  {
                    key: "regularity",
                    label: "方向规则程度",
                    min: 0,
                    max: 100,
                    step: 5,
                    unit: "%",
                  },
                  {
                    key: "curvature",
                    label: "道路缓弯程度",
                    min: 0,
                    max: 100,
                    step: 5,
                    unit: "%",
                  },
                ] as const
              ).map((s) => (
                <label className="slider-field" key={s.key}>
                  <span>
                    {s.label}
                    <b>
                      {config[s.key] ?? 60}
                      <small>{s.unit}</small>
                    </b>
                  </span>
                  <input
                    aria-label={s.label}
                    type="range"
                    min={s.min}
                    max={s.max}
                    step={s.step}
                    value={config[s.key] ?? 60}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, [s.key]: +e.target.value }))
                    }
                  />
                </label>
              ))}
            </div>
            <label className="field-label" htmlFor="seed">
              随机种子 <span>相同输入，相同结果</span>
            </label>
            <div className="seed-field">
              <input
                id="seed"
                type="number"
                value={config.seed}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    seed: Number(e.target.value) || 0,
                  }))
                }
              />
              <button
                aria-label="更换随机种子"
                title="更换随机种子"
                onClick={() =>
                  setConfig((c) => ({
                    ...c,
                    seed:
                      crypto.getRandomValues(new Uint32Array(1))[0] % 1000000,
                  }))
                }
              >
                <Sparkles size={15} />
              </button>
            </div>
            <button
              className="generate-button"
              disabled={!currentRegion || busy}
              onClick={() =>
                bus.emit("generation.requested", {
                  regionId: currentRegion!.id,
                  config,
                })
              }
            >
              {busy ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <GitBranch size={17} />
              )}{" "}
              {busy
                ? "正在计算…"
                : p.roads.some((r) => r.regionId === currentRegion?.id)
                  ? "重新生成当前片区"
                  : "生成片区支路"}
              <ArrowUpRight size={16} />
            </button>
            {busy && (
              <button
                className="text-button"
                onClick={() =>
                  bus.emit("generation.cancel.requested", undefined)
                }
              >
                取消计算
              </button>
            )}
            <p className="muted">人工道路始终保留 · 不自动生成桥梁</p>
            {currentRegion?.analysis && (
              <details className="generation-report">
                <summary>上次分层规划报告</summary>
                <ol>
                  {currentRegion.analysis.stages.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                <div className="report-stats">
                  <span>
                    {currentRegion.analysis.districts.length} 个密度片区
                  </span>
                  <span>
                    {currentRegion.analysis.metrics.blocks} 个闭合街区
                  </span>
                  <span>
                    {currentRegion.analysis.metrics.internalDeadEnds} 处内部断头
                  </span>
                  <span>
                    {currentRegion.analysis.metrics.boundaryExits}{" "}
                    处裁切边界出口
                  </span>
                </div>
                <p className="muted">
                  已清理 {currentRegion.analysis.metrics.removed}{" "}
                  段冲突或悬空道路；保留人工道路。
                </p>
                {currentRegion.analysis.fit && (
                  <p className="muted">
                    {currentRegion.analysis.fit.candidates} 组候选 · 代理代价{" "}
                    {currentRegion.analysis.fit.baselineLoss.toFixed(2)} →{" "}
                    {currentRegion.analysis.fit.selectedLoss.toFixed(2)}
                    。仅比较方向与疏密，不代表城市相似率。
                  </p>
                )}
                {currentRegion.analysis.curves && (
                  <p className="muted">
                    {currentRegion.analysis.curves.curvedRoads} 段缓弯中心线 ·
                    实际幅度 {Math.round(currentRegion.analysis.curves.applied)}{" "}
                    / 100。道路数据与导出同步弯曲。
                  </p>
                )}
                {currentRegion.analysis.warnings.map((w) => (
                  <p className="report-warning" key={w}>
                    {w}
                  </p>
                ))}
              </details>
            )}
          </section>
          <section className="layers-section">
            <button
              className="section-title layer-title"
              onClick={() => setLayerOpen(!layerOpen)}
            >
              <h2>
                <Layers size={15} />
                <span>图层与约束</span>
              </h2>
              <ChevronDown size={15} />
            </button>
            {layerOpen && (
              <>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showDistricts}
                    onChange={(e) => setShowDistricts(e.target.checked)}
                  />
                  <span className="layer-dot terrain" />
                  片区与密度
                </label>
                <label className="field-label" htmlFor="road-layer">
                  道路层级
                </label>
                <select
                  id="road-layer"
                  value={roadLayer}
                  onChange={(e) => {
                    setRoadLayer(e.target.value as typeof roadLayer);
                    setSelected(null);
                  }}
                >
                  <option value="all">全部道路</option>
                  <option value="connector">人工主干道 + 跨片区连接</option>
                  <option value="local">人工主干道 + 内部支路</option>
                </select>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showBackground}
                    onChange={(e) => setShowBackground(e.target.checked)}
                  />
                  <span className="layer-dot terrain" />
                  地形底图
                  <span className="count">{p.background ? "1" : "0"}</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={grid}
                    onChange={(e) => setGrid(e.target.checked)}
                  />
                  <span className="layer-dot grid-dot" />
                  参考网格
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showConstraints}
                    onChange={(e) => setShowConstraints(e.target.checked)}
                  />
                  <span className="layer-dot water-dot" />
                  水域与禁建区<span className="count">{p.masks.length}</span>
                </label>
                {p.background && (
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() =>
                      bus.emit("recognition.requested", { kind: "water" })
                    }
                  >
                    <Waves size={13} />
                    识别蓝色水域（实验）
                  </button>
                )}
              </>
            )}
          </section>
          <div className="sidebar-note">
            <span className="note-dot" />
            <div>
              想法先落在地图上。
              <small>所有计算在本地完成，记得保存项目。</small>
            </div>
          </div>
        </aside>
        <main className="canvas-wrap" ref={wrap}>
          <svg
            ref={svg}
            className={`map-canvas tool-${tool}`}
            viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
            onPointerDown={pointerDown}
            onPointerMove={pointerMove}
            onPointerUp={pointerUp}
            onPointerCancel={() => {
              gesture.current = null;
              setDragPreview(null);
            }}
            onDoubleClick={() => {
              if (draft.length) finish();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setDraft([]);
            }}
            onClick={clearSelection}
          >
            <defs>
              <pattern
                id="paper-grid"
                width={gridStep}
                height={gridStep}
                patternUnits="userSpaceOnUse"
                x={candidate?.offsetX ?? 0}
                y={candidate?.offsetY ?? 0}
              >
                <path
                  d={`M ${gridStep} 0 L 0 0 0 ${gridStep}`}
                  fill="none"
                  stroke={candidate ? "#79a590" : "#d8ded5"}
                  strokeWidth={0.7 / zoom}
                />
              </pattern>
              <pattern
                id="no-build"
                width={12 / zoom}
                height={12 / zoom}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2={12 / zoom}
                  stroke="#ca8678"
                  strokeWidth={2 / zoom}
                />
              </pattern>
              <clipPath id="project-clip">
                <rect width={p.width} height={p.height} />
              </clipPath>
            </defs>
            <rect
              x={p.width * 0.007}
              y={p.height * 0.009}
              width={p.width}
              height={p.height}
              fill="#192c2410"
            />
            <rect
              width={p.width}
              height={p.height}
              fill="#fffefa"
              stroke="#d6dcd2"
              strokeWidth={1 / zoom}
            />
            <g clipPath="url(#project-clip)">
              {showBackground && p.background && (
                <image
                  href={p.background.data}
                  width={p.width}
                  height={p.height}
                  opacity="0.76"
                />
              )}
              {grid && gridVisible && (
                <rect
                  width={p.width}
                  height={p.height}
                  fill="url(#paper-grid)"
                />
              )}
              {p.regions.map((r, i) => (
                <g key={r.id}>
                  <polygon
                    data-item="region"
                    points={path(r.points)}
                    fill={
                      r.id === currentRegion?.id ? "#337f6210" : "#337f6205"
                    }
                    stroke={r.id === currentRegion?.id ? "#4b8e70" : "#9bb9a7"}
                    strokeWidth={1.5 / zoom}
                    strokeDasharray={`${7 / zoom} ${5 / zoom}`}
                    onPointerUp={(e) => {
                      if (tool === "select") {
                        e.stopPropagation();
                        setSelected(r.id);
                        setRegionId(r.id);
                        setConfig(r.config);
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                  <text
                    x={r.points[0].x + 10 / zoom}
                    y={r.points[0].y + 22 / zoom}
                    fontSize={11 / zoom}
                    fill="#4b8168"
                  >
                    片区 {String(i + 1).padStart(2, "0")}
                  </text>
                </g>
              ))}
              {showDistricts &&
                currentRegion?.analysis?.districts.map((d, i) => (
                  <g key={d.id} pointerEvents="none" data-item="district">
                    <polygon
                      points={path(d.points)}
                      fill={`hsl(${105 + (i % 4) * 10} 28% ${84 - d.density * 12}%)`}
                      fillOpacity=".23"
                      stroke="#93ab83"
                      strokeWidth={0.7 / zoom}
                    />
                    <text
                      x={
                        d.points.reduce((s, q) => s + q.x, 0) / d.points.length
                      }
                      y={
                        d.points.reduce((s, q) => s + q.y, 0) / d.points.length
                      }
                      fill="#547744"
                      fontSize={10 / zoom}
                    >
                      {Math.round(d.density * 100)}%
                    </text>
                  </g>
                ))}
              {showConstraints &&
                p.masks.map((m) => (
                  <polygon
                    key={m.id}
                    data-item="mask"
                    points={path(m.points)}
                    fill={m.kind === "water" ? "#9ec9dd" : "url(#no-build)"}
                    fillOpacity={m.kind === "water" ? 0.68 : 0.5}
                    stroke={
                      m.id === selected
                        ? "#be6651"
                        : m.kind === "water"
                          ? "#74a9c0"
                          : "#ca8678"
                    }
                    strokeWidth={(m.id === selected ? 2 : 1) / zoom}
                    onPointerUp={(e) => {
                      if (tool === "select") {
                        e.stopPropagation();
                        setSelected(m.id);
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ))}
              {p.roads
                .filter(
                  (r) =>
                    roadLayer === "all" ||
                    r.source === "manual" ||
                    (roadLayer === "connector" ? r.level === 2 : r.level === 3),
                )
                .map((r) => {
                  const pts =
                    dragPreview?.id === r.id
                      ? r.points.map((q, i) =>
                          i === dragPreview.index ? dragPreview.p : q,
                        )
                      : r.points;
                  return (
                    <g key={r.id} data-item="road">
                      <polyline
                        points={path(pts)}
                        fill="none"
                        stroke={
                          r.id === selected
                            ? "#da8b43"
                            : r.source === "manual"
                              ? "#233f34"
                              : "#5d7567"
                        }
                        strokeWidth={
                          (r.level === 1 ? 4 : r.level === 2 ? 2.5 : 1.5) / zoom
                        }
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={
                          r.layer === "elevated"
                            ? `${8 / zoom} ${5 / zoom}`
                            : undefined
                        }
                      />
                      <polyline
                        points={path(pts)}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={14 / zoom}
                        onPointerUp={(e) => {
                          if (tool === "select") {
                            e.stopPropagation();
                            setSelected(r.id);
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </g>
                  );
                })}
              {road?.points.map((q, i) => {
                const at =
                  dragPreview?.id === road.id && dragPreview.index === i
                    ? dragPreview.p
                    : q;
                return (
                  <circle
                    key={i}
                    cx={at.x}
                    cy={at.y}
                    r={5 / zoom}
                    fill={road.locked ? "#dfdfd6" : "#fff"}
                    stroke="#b97f3e"
                    strokeWidth={1.5 / zoom}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (road.locked) return;
                      gesture.current = {
                        kind: "node",
                        x: e.clientX,
                        y: e.clientY,
                        view: { ...view },
                        id: road.id,
                        index: i,
                        moved: false,
                      };
                      svg.current?.setPointerCapture(e.pointerId);
                    }}
                  />
                );
              })}
              {draft.length > 0 && (
                <g pointerEvents="none">
                  <polyline
                    points={path([...draft, ...(hover ? [snap(hover)] : [])])}
                    fill={
                      ["region", "water", "noBuild"].includes(tool)
                        ? "#619a7715"
                        : "none"
                    }
                    stroke={tool === "water" ? "#679ebc" : "#3f8c67"}
                    strokeWidth={2 / zoom}
                    strokeDasharray={`${6 / zoom} ${3 / zoom}`}
                  />
                  {draft.map((q, i) => (
                    <circle
                      key={i}
                      cx={q.x}
                      cy={q.y}
                      r={4 / zoom}
                      fill="#fff"
                      stroke="#3f8c67"
                      strokeWidth={2 / zoom}
                    />
                  ))}
                </g>
              )}
            </g>
          </svg>
          <div className="canvas-top">
            <div className="toolbox">
              {tools.map(({ id, icon: Icon, label, key }, i) => (
                <button
                  key={id}
                  aria-label={label}
                  title={`${label} (${key})`}
                  className={`${tool === id ? "active" : ""} ${i === 2 || i === 4 ? "tool-separator" : ""}`}
                  onClick={() => changeTool(id)}
                >
                  <Icon size={18} />
                </button>
              ))}
            </div>
            <div className="history-tools">
              <button
                aria-label="撤销"
                title="撤销 Ctrl+Z"
                disabled={!undo}
                onClick={() => bus.emit("history.undo", undefined)}
              >
                <Undo2 size={17} />
              </button>
              <button
                aria-label="重做"
                disabled={!redo}
                onClick={() => bus.emit("history.redo", undefined)}
              >
                <Redo2 size={17} />
              </button>
            </div>
            <div className="canvas-label">
              <span className="live-dot" />
              本地规划<span> / </span>
              {p.width} × {p.height}
            </div>
          </div>
          {!p.roads.length && !p.background && !draft.length && (
            <div className="empty-state">
              <div className="empty-symbol">
                <Route size={35} strokeWidth={1.2} />
              </div>
              <span className="eyebrow">A CITY STARTS WITH A LINE</span>
              <h1>从一条路，开始一座城。</h1>
              <p>
                导入你的世界，或在空白画布上自由规划。
                <br />
                绘制主干道，圈选片区，让支路自然生长。
              </p>
              <button onClick={() => changeTool("road")}>
                开始画主干道
                <ArrowUpRight size={16} />
              </button>
              <small>按 P 绘制 · 按 R 圈选 · Enter 完成</small>
            </div>
          )}
          {draft.length > 0 && (
            <div className="drawing-bar">
              <span>
                <span className="live-dot" />
                正在绘制 · {draft.length} 个点
              </span>
              <button onClick={finish}>
                <Check size={15} />
                完成
              </button>
              <button aria-label="取消绘制" onClick={() => setDraft([])}>
                <X size={15} />
              </button>
            </div>
          )}
          {selected && (
            <div className="selection-card">
              <div>
                <span className="eyebrow">SELECTED</span>
                <strong>
                  {road
                    ? road.layer === "elevated"
                      ? "架空道路"
                      : road.source === "manual"
                        ? "人工主干道"
                        : "生成支路"
                    : p.regions.some((r) => r.id === selected)
                      ? "生成片区"
                      : "约束遮罩"}
                </strong>
              </div>
              <div>
                {road && (
                  <button
                    title={road.locked ? "解锁道路" : "锁定道路"}
                    aria-label={road.locked ? "解锁道路" : "锁定道路"}
                    onClick={() => bus.emit("road.lock", { id: selected })}
                  >
                    {road.locked ? (
                      <LockKeyhole size={16} />
                    ) : (
                      <LockKeyholeOpen size={16} />
                    )}
                  </button>
                )}
                <button
                  title="删除选中对象"
                  aria-label="删除选中对象"
                  onClick={() => {
                    bus.emit("item.delete", { id: selected });
                    if (!road?.locked) setSelected(null);
                  }}
                >
                  <Trash2 size={16} />
                </button>
                <button aria-label="取消选择" onClick={() => setSelected(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>
          )}
          <div className="canvas-bottom">
            <div className="legend">
              <span>
                <i className="line manual" />
                人工主干道
              </span>
              <span>
                <i className="line generated" />
                自动支路
              </span>
              <span>
                <i className="line elevated" />
                桥梁 / 高架
              </span>
            </div>
            <div className="view-tools">
              <button aria-label="缩小" onClick={() => zoomBy(1.25)}>
                <Minus size={16} />
              </button>
              <span>{Math.round(zoom * 100)}%</span>
              <button aria-label="放大" onClick={() => zoomBy(0.8)}>
                <Plus size={16} />
              </button>
              <i />
              <button aria-label="适应画布" title="适应画布" onClick={fit}>
                <Maximize size={16} />
              </button>
            </div>
          </div>
          <div className="map-scale">
            <span style={{ width: 80 }} />
            <small>
              {Math.round(
                80 /
                  zoom /
                  (p.calibration.status === "confirmed"
                    ? (candidate?.spacing ?? 1)
                    : 1),
              )}{" "}
              {unit}
            </small>
          </div>
        </main>
      </div>
      <footer>
        <span className={`notice ${busy ? "working" : ""}`} role="status">
          {busy ? (
            <LoaderCircle size={12} className="spin" />
          ) : (
            <span className="live-dot" />
          )}
          {notice}
        </span>
        <span className="footer-hint">{hints[tool]}</span>
        <span className="coordinates">
          <MapPin size={12} />
          {hover ? `${Math.round(hover.x)}, ${Math.round(hover.y)}` : "—, —"}
          <b>
            {p.roads.length} 道路 · {graph.nodes.length} 节点
          </b>
        </span>
      </footer>
      <input
        ref={imageInput}
        aria-label="导入地形图文件"
        type="file"
        accept=".png,.jpg,.jpeg"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) bus.emit("background.import", { file: f });
          e.target.value = "";
        }}
      />
      <input
        ref={projectInput}
        aria-label="打开项目文件"
        type="file"
        accept=".json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) bus.emit("project.import", { file: f });
          e.target.value = "";
        }}
      />
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <article className="help-modal" onClick={(e) => e.stopPropagation()}>
            <button
              className="modal-close"
              aria-label="关闭指南"
              onClick={() => setHelp(false)}
            >
              <X size={20} />
            </button>
            <span className="eyebrow">YOUR FIRST NEIGHBOURHOOD</span>
            <h2>三步，长出一片街区。</h2>
            <ol>
              <li>
                <strong>画下骨架</strong>
                <p>按 P 逐点画主干道，Enter 完成。按 B 画桥梁或高架。</p>
              </li>
              <li>
                <strong>圈选片区</strong>
                <p>按 R 圈出至少三个顶点的区域，让它覆盖一段地面主干道。</p>
              </li>
              <li>
                <strong>让支路生长</strong>
                <p>
                  调整街区尺度与密度，点击生成。不满意可以换种子、局部重做或撤销。
                </p>
              </li>
            </ol>
            <p>
              滚轮缩放，空格拖动平移。选中道路后解锁，拖动节点修改。水域
              W、禁建区 N，均可选中删除后重画。
            </p>
            <p className="muted">
              比例尺与蓝色水域识别为实验功能，尚待真实 Minecraft
              地图核验。桥梁连接仅支持同一条人工折线，不自动创建上下匝道。项目需手动保存。
            </p>
            <button className="primary full" onClick={() => setHelp(false)}>
              开始规划
              <ArrowUpRight size={16} />
            </button>
          </article>
        </div>
      )}
    </div>
  );
}
