import type {
  Config,
  FitSignature,
  GenerationReport,
  Project,
  Region,
  Road,
} from "./model";
import { buildHierarchy } from "./planning/hierarchy";
import type { Candidate, Tuning } from "./planning/hierarchy";
import {
  fitLoss,
  rasterSignature,
  referenceTarget,
  referenceVersion,
} from "./planning/fitting";

export type GenerationResult = {
  roads: Road[];
  message: string;
  report: GenerationReport;
};
export type GenerationProgress = {
  phase: string;
  completed: number;
  total: number;
};
// Pure iterator: the Worker owns progress events and cancellation.
export function* generateSteps(
  project: Project,
  region: Region,
  config: Config,
): Generator<GenerationProgress, GenerationResult> {
  const style = config.style ?? "french",
    fitting = style === "french" && config.fit !== false;
  const baseline: Tuning =
    style === "grid"
      ? { rotation: 0, aspect: 1.5, variation: 0.1, diagonal: 0 }
      : style === "organic"
        ? { rotation: 0.9, aspect: 1.4, variation: 0.7, diagonal: 0.5 }
        : { rotation: 0.48, aspect: 1.5, variation: 0.45, diagonal: 0.7 };
  const choices: Tuning[] = fitting
    ? [
        baseline,
        { rotation: 0.85, aspect: 1.4, variation: 0.55, diagonal: 1.2 },
        { rotation: 1.2, aspect: 1.6, variation: 0.65, diagonal: 1 },
        { rotation: 0.65, aspect: 1.9, variation: 0.8, diagonal: 1.5 },
        { rotation: 1.4, aspect: 1.25, variation: 0.4, diagonal: 0.5 },
      ]
    : [baseline];
  let best: Candidate | null = null,
    bestSignature: FitSignature | undefined,
    bestLoss = Infinity,
    baselineLoss = Infinity,
    baselineCount = 0,
    evaluated = 0;
  const fixed = project.roads.filter(
    (r) => r.regionId !== region.id || r.source === "manual" || r.locked,
  );
  for (let i = 0; i < choices.length; i++) {
    yield {
      phase: `分层规划${fitting ? ` · 参考拟合候选 ${i + 1}/${choices.length}` : ""}`,
      completed: i,
      total: choices.length,
    };
    const candidate = buildHierarchy(project, region, config, choices[i]);
    evaluated++;
    if (i === 0) baselineCount = candidate.roads.length;
    const signature = fitting
      ? rasterSignature([...fixed, ...candidate.roads], region.points)
      : undefined;
    const loss = signature ? fitLoss(signature) : 0;
    if (i === 0) baselineLoss = loss;
    const viable =
      i === 0 || candidate.roads.length >= Math.max(1, baselineCount * 0.65);
    if (viable && loss < bestLoss) {
      best = candidate;
      bestLoss = loss;
      bestSignature = signature;
    }
    if (!candidate.roads.length && i === 0) break;
  }
  const chosen = best!;
  if (fitting && bestSignature)
    chosen.report.fit = {
      method: "六图方向与密度代理的确定性候选搜索（非模型训练）",
      referenceVersion,
      candidates: evaluated,
      baselineLoss,
      selectedLoss: bestLoss,
      signature: bestSignature,
      target: referenceTarget,
    };
  const m = chosen.report.metrics;
  return {
    ...chosen,
    message: chosen.roads.length
      ? `${style === "french" ? "法式" : style === "grid" ? "规则网格" : style === "organic" ? "有机" : "混合"}分层规划完成 · ${chosen.report.districts.length} 片区 · ${m.connectors} 连接段 + ${m.localRoads} 内部段 · ${m.internalDeadEnds} 内部断头${chosen.report.warnings.length ? " · 部分约束见规划报告" : ""}`
      : chosen.report.warnings.join(" "),
  };
}
export function generate(
  project: Project,
  region: Region,
  config: Config,
): GenerationResult {
  const steps = generateSteps(project, region, config);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}
