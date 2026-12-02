import type {
  Calibration,
  Config,
  Point,
  Project,
  Road,
  ScaleCandidate,
  GenerationReport,
} from "./model";
export type Events = {
  "road.add": { points: Point[]; layer: Road["layer"] };
  "road.move": { id: string; index: number; point: Point };
  "road.lock": { id: string };
  "item.delete": { id: string };
  "region.add": { points: Point[]; config: Config };
  "mask.add": { points: Point[]; kind: "water" | "noBuild" };
  "generation.requested": { regionId: string; config: Config };
  "generation.cancel.requested": undefined;
  "recognition.requested": { kind: "scale" | "water" };
  "scale.preview": { candidate: ScaleCandidate };
  "scale.confirm": undefined;
  "history.undo": undefined;
  "history.redo": undefined;
  "project.new": undefined;
  "project.import": { file: File };
  "background.import": { file: File };
  "project.rename": { name: string };
  "export.requested": {
    format: "json" | "svg" | "png";
    includeBackground: boolean;
  };
  "export.completed": { format: "json" | "svg" | "png" };
  "project.changed": { projectId: string; revision: number };
  "generation.completed": {
    requestId: string;
    inputRevision: number;
    regionId: string;
    roads: Road[];
    config: Config;
    message: string;
    report: GenerationReport;
  };
  "generation.progressed": {
    requestId: string;
    phase: string;
    completed: number;
    total: number;
  };
  "recognition.completed": {
    requestId: string;
    inputRevision: number;
    kind: "scale" | "water";
    result: unknown;
  };
  "operation.failed": { message: string };
  "calibration.changed": { calibration: Calibration };
  "project.loaded": { project: Project };
};
type Handler<T> = (payload: T) => void;
class EventBus {
  private handlers = new Map<keyof Events, Set<Handler<never>>>();
  on<K extends keyof Events>(type: K, fn: Handler<Events[K]>) {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(fn as Handler<never>);
    return () => {
      set.delete(fn as Handler<never>);
    };
  }
  emit<K extends keyof Events>(type: K, payload: Events[K]) {
    this.handlers.get(type)?.forEach((fn) => fn(payload as never));
  }
}
export const bus = new EventBus();
