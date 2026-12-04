import { describe, expect, it } from "vitest";
import * as knotri from "./index.js";

describe("package surface", () => {
  it("exposes the kernel entry points a host needs", () => {
    expect(typeof knotri.createKernel).toBe("function");
    expect(typeof knotri.mergeCovenants).toBe("function");
    expect(typeof knotri.preflight).toBe("function");
    expect(typeof knotri.harmonize).toBe("function");
    expect(typeof knotri.workerConformance).toBe("function");
    expect(typeof knotri.conformanceMessage).toBe("function");
  });
});
