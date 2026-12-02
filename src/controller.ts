import { bus } from "./events";
import { emptyProject, uid } from "./model";
import type { Project, Config, Road, Mask, ScaleCandidate } from "./model";
import { buildGraph, validPolygon } from "./geometry";
import {
  exportProject,
  imagePixels,
  readBackground,
  validateProject,
} from "./io";

type State = {
  project: Project;
  busy: boolean;
  notice: string;
  undo: number;
  redo: number;
  activeRegion: string | null;
};
let state: State = {
  project: emptyProject(),
  busy: false,
  notice: "从一条主干道开始，规划你的下一座城市。",
  undo: 0,
  redo: 0,
  activeRegion: null,
};
const listeners = new Set<() => void>(),
  past: Project[] = [],
  future: Project[] = [];
export const store = {
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  getSnapshot: () => state,
};
const publish = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
};
let worker: Worker | null = null,
  task: {
    id: string;
    revision: number;
    kind: string;
    regionId?: string;
    config?: Config;
  } | null = null;
function cancel() {
  worker?.terminate();
  worker = null;
  task = null;
  publish({ busy: false });
}
function commit(update: (p: Project) => void, message?: string) {
  const before = state.project,
    next = structuredClone(before);
  update(next);
  past.push(before);
  if (past.length > 40) past.shift();
  future.length = 0;
  next.revision = before.revision + 1;
  cancel();
  publish({
    project: next,
    undo: past.length,
    redo: 0,
    ...(message ? { notice: message } : {}),
  });
  bus.emit("project.changed", { projectId: next.id, revision: next.revision });
}
function launch(
  kind: string,
  payload: unknown,
  extra: { regionId?: string; config?: Config } = {},
) {
  cancel();
  const current = {
    id: uid(),
    revision: state.project.revision,
    kind,
    ...extra,
  };
  task = current;
  publish({
    busy: true,
    notice:
      kind === "generate" ? "正在划分片区并规划分层道路…" : "正在分析原始图像…",
  });
  worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (e) => {
    if (!task || e.data.id !== task.id) return;
    if (e.data.progress) {
      bus.emit("generation.progressed", {
        requestId: task.id,
        ...e.data.progress,
      });
      return;
    }
    if (e.data.error) {
      cancel();
      publish({ notice: `操作失败：${e.data.error}` });
      return;
    }
    const t = task;
    cancel();
    if (t.revision !== state.project.revision) {
      publish({ notice: "输入已更新，已忽略过期计算结果。" });
      return;
    }
    if (kind === "generate")
      bus.emit("generation.completed", {
        requestId: t.id,
        inputRevision: t.revision,
        regionId: t.regionId!,
        roads: e.data.result.roads,
        config: t.config!,
        message: e.data.result.message,
        report: e.data.result.report,
      });
    else
      bus.emit("recognition.completed", {
        requestId: t.id,
        inputRevision: t.revision,
        kind: kind as "scale" | "water",
        result: e.data.result,
      });
  };
  worker.onerror = () => {
    cancel();
    publish({ notice: "计算未完成，请减少区域大小后重试。" });
  };
  worker.postMessage({ id: current.id, kind, payload });
}
bus.on("road.add", ({ points, layer }) =>
  commit((p) => {
    p.roads.push({
      id: uid(),
      points,
      layer,
      source: "manual",
      locked: true,
      level: 1,
    });
  }, "主干道已保存并锁定，自动生成会保留它。"),
);
bus.on("road.move", ({ id, index, point }) => {
  const r = state.project.roads.find((r) => r.id === id);
  if (!r || r.locked) return;
  const old = r.points[index];
  commit((p) => {
    for (const road of p.roads) {
      if (
        road.locked ||
        road.layer !== r.layer ||
        (r.layer === "elevated" && road.id !== r.id)
      )
        continue;
      road.points = road.points.map((q) =>
        Math.hypot(q.x - old.x, q.y - old.y) < 0.001 ? point : q,
      );
    }
  }, "节点位置已更新。");
});
bus.on("road.lock", ({ id }) =>
  commit((p) => {
    const r = p.roads.find((r) => r.id === id);
    if (r) r.locked = !r.locked;
  }),
);
bus.on("item.delete", ({ id }) => {
  if (state.project.roads.find((r) => r.id === id)?.locked) {
    publish({ notice: "请先解锁道路，再删除。" });
    return;
  }
  commit((p) => {
    p.roads = p.roads.filter((r) => r.id !== id && r.regionId !== id);
    p.regions = p.regions.filter((r) => r.id !== id);
    p.masks = p.masks.filter((r) => r.id !== id);
  }, "已删除选中对象。");
  if (state.activeRegion === id) publish({ activeRegion: null });
});
bus.on("region.add", ({ points, config }) => {
  if (!validPolygon(points)) {
    publish({ notice: "区域不能自相交或过小，请重新圈选。" });
    return;
  }
  const id = uid();
  commit(
    (p) => p.regions.push({ id, points, config }),
    "区域已创建，现在可以生成支路。",
  );
  publish({ activeRegion: id });
});
bus.on("mask.add", ({ points, kind }) => {
  if (!validPolygon(points)) {
    publish({ notice: "遮罩不能自相交或过小，请重新圈选。" });
    return;
  }
  commit((p) => p.masks.push({ id: uid(), points, kind }), "约束区域已标记。");
});
bus.on("generation.requested", ({ regionId, config }) => {
  const region = state.project.regions.find((r) => r.id === regionId);
  if (!region) {
    publish({ notice: "请先圈选一个支路生成区域。" });
    return;
  }
  launch(
    "generate",
    { project: state.project, region, config },
    { regionId, config },
  );
});
bus.on("generation.cancel.requested", () => {
  cancel();
  publish({ notice: "已取消计算，原有路网保持不变。" });
});
bus.on(
  "generation.completed",
  ({ inputRevision, regionId, roads, config, message, report }) => {
    if (inputRevision !== state.project.revision) return;
    if (!roads.length) {
      publish({ notice: message });
      return;
    }
    commit((p) => {
      p.roads = p.roads.filter(
        (r) => r.regionId !== regionId || r.source === "manual" || r.locked,
      );
      const retained = new Set(p.roads.map((r) => r.id));
      p.roads.push(...roads.filter((r) => !retained.has(r.id)));
      const reg = p.regions.find((r) => r.id === regionId);
      if (reg) {
        reg.config = config;
        reg.analysis = report;
      }
      p.algorithmVersion = report.version;
    }, message);
  },
);
bus.on("generation.progressed", ({ requestId, phase, completed, total }) => {
  if (task?.id === requestId)
    publish({ notice: `${phase} · ${completed}/${total}` });
});
bus.on("recognition.requested", async ({ kind }) => {
  const revision = state.project.revision;
  try {
    const pixels = await imagePixels(state.project);
    if (revision !== state.project.revision) return;
    launch(kind, pixels);
  } catch (e) {
    bus.emit("operation.failed", { message: String(e) });
  }
});
bus.on("recognition.completed", ({ inputRevision, kind, result }) => {
  if (inputRevision !== state.project.revision) return;
  if (kind === "scale") {
    const r = result as { candidates: ScaleCandidate[]; message: string };
    commit((p) => {
      p.calibration = {
        status: r.candidates.length ? "pending" : "uncalibrated",
        candidates: r.candidates,
        method: "edge-grid-0.1",
      };
    }, r.message);
  } else {
    const r = result as { masks: Mask[]; message: string };
    commit((p) => {
      p.masks = p.masks.filter((m) => !m.automatic);
      p.masks.push(...r.masks);
    }, r.message);
  }
});
bus.on("scale.preview", ({ candidate }) =>
  commit((p) => {
    p.calibration.selected = candidate;
    p.calibration.status = "pending";
  }, "已叠加候选网格，检查与地形方块边界是否吻合。"),
);
bus.on("scale.confirm", () => {
  if (state.project.calibration.selected)
    commit((p) => {
      p.calibration.status = "confirmed";
    }, "已确认比例尺。现有道路位置保持不变。");
});
bus.on("history.undo", () => {
  const prev = past.pop();
  if (!prev) return;
  cancel();
  future.push(state.project);
  publish({
    project: { ...prev, revision: state.project.revision + 1 },
    undo: past.length,
    redo: future.length,
    notice: "已撤销。",
  });
});
bus.on("history.redo", () => {
  const next = future.pop();
  if (!next) return;
  cancel();
  past.push(state.project);
  publish({
    project: { ...next, revision: state.project.revision + 1 },
    undo: past.length,
    redo: future.length,
    notice: "已重做。",
  });
});
bus.on("project.new", () => {
  commit(
    (p) => Object.assign(p, emptyProject()),
    "已新建空白规划，旧规划可撤销恢复。",
  );
  publish({ activeRegion: null });
});
bus.on("project.rename", ({ name }) => {
  if (name.trim() && name !== state.project.name)
    commit((p) => {
      p.name = name.trim().slice(0, 80);
    });
});
bus.on("background.import", async ({ file }) => {
  const revision = state.project.revision;
  try {
    const background = await readBackground(file);
    if (revision !== state.project.revision) {
      publish({ notice: "导入期间项目已修改，请重新导入。" });
      return;
    }
    commit((p) => {
      Object.assign(p, emptyProject());
      p.background = background;
      p.width = background.width;
      p.height = background.height;
      p.name = file.name.replace(/\.[^.]+$/, "");
    }, "底图已导入，原项目可撤销恢复。比例尺尚未校准。");
    publish({ activeRegion: null });
  } catch (e) {
    bus.emit("operation.failed", { message: String(e) });
  }
});
bus.on("project.import", async ({ file }) => {
  const revision = state.project.revision;
  try {
    if (file.size > 48 * 1024 * 1024) throw Error("项目文件超过 48 MB");
    const project = validateProject(JSON.parse(await file.text()));
    if (revision !== state.project.revision) {
      publish({ notice: "读取期间项目已修改，请重新打开。" });
      return;
    }
    bus.emit("project.loaded", { project });
  } catch (e) {
    bus.emit("operation.failed", { message: `无法打开项目：${String(e)}` });
  }
});
bus.on("project.loaded", ({ project }) => {
  commit(
    (p) => Object.assign(p, project),
    "项目已恢复，底图随 JSON 一同保存。",
  );
  publish({ activeRegion: project.regions[0]?.id ?? null });
});
bus.on("export.requested", async ({ format, includeBackground }) => {
  try {
    await exportProject(
      state.project,
      buildGraph(state.project.roads),
      format,
      includeBackground,
    );
    bus.emit("export.completed", { format });
  } catch (e) {
    bus.emit("operation.failed", { message: `导出失败：${String(e)}` });
  }
});
bus.on("export.completed", ({ format }) =>
  publish({
    notice:
      format === "json"
        ? "项目已下载（包含底图与拓扑），可稍后继续编辑。"
        : `已导出 ${format.toUpperCase()} 参考图。`,
  }),
);
bus.on("operation.failed", ({ message }) => publish({ notice: message }));
