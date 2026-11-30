import { generate } from "./generator";
import { detectScale, detectWater } from "./recognition";
import type { Project, Region, Config } from "./model";
self.onmessage = (event: MessageEvent) => {
  const { id, kind, payload } = event.data;
  try {
    let result;
    if (kind === "generate") {
      const p = payload as { project: Project; region: Region; config: Config };
      result = generate(p.project, p.region, p.config);
    } else if (kind === "scale") result = detectScale(payload);
    else result = detectWater(payload);
    self.postMessage({ id, kind, result });
  } catch (e) {
    self.postMessage({
      id,
      kind,
      error: e instanceof Error ? e.message : String(e),
    });
  }
};
