export type Point = { x: number; y: number };
export type Road = {
  id: string;
  points: Point[];
  layer: "ground" | "elevated";
  source: "manual" | "generated";
  regionId?: string;
  locked: boolean;
  level: 1 | 2 | 3;
};
export type Config = {
  spacing: number;
  density: number;
  regularity: number;
  seed: number;
};
export type Region = { id: string; points: Point[]; config: Config };
export type Mask = {
  id: string;
  points: Point[];
  kind: "water" | "noBuild";
  automatic?: boolean;
};
export type ScaleCandidate = {
  spacing: number;
  offsetX: number;
  offsetY: number;
  score: number;
};
export type Calibration = {
  status: "uncalibrated" | "pending" | "confirmed";
  candidates: ScaleCandidate[];
  selected?: ScaleCandidate;
  method: string;
};
export type Project = {
  schemaVersion: 1;
  algorithmVersion: string;
  id: string;
  name: string;
  revision: number;
  width: number;
  height: number;
  roads: Road[];
  regions: Region[];
  masks: Mask[];
  background?: {
    id: string;
    name: string;
    data: string;
    width: number;
    height: number;
  };
  calibration: Calibration;
};
export type Graph = {
  nodes: (Point & { id: string; layer: string })[];
  edges: { id: string; roadId: string; from: string; to: string }[];
};
export const defaults: Config = {
  spacing: 96,
  density: 65,
  regularity: 70,
  seed: 2026,
};
export function emptyProject(): Project {
  return {
    schemaVersion: 1,
    algorithmVersion: "growth-0.1",
    id: crypto.randomUUID(),
    name: "未命名规划",
    revision: 0,
    width: 1600,
    height: 1200,
    roads: [],
    regions: [],
    masks: [],
    calibration: { status: "uncalibrated", candidates: [], method: "none" },
  };
}
export const uid = () => crypto.randomUUID();
