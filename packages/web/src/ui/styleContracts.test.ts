import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const llmConfigs = read("src/pages/LlmConfigsPage.vue");
const metricTile = read("src/ui/patterns/MetricTile.vue");
const progress = read("src/ui/primitives/AppProgress.vue");
const arbitration = read("src/pages/ArbitrationPage.vue");
const dashboard = read("src/pages/DashboardPage.vue");
const roundCreate = read("src/components/RoundCreateWizard.vue");

describe("style contracts", () => {
  it("does not dim disabled LLM cards as a whole", () => {
    expect(llmConfigs).not.toMatch(/opacity:\s*0\.78/);
    expect(llmConfigs).toMatch(
      /\.roster-card--disabled\s*\{[^}]*border-color:\s*var\(--line-strong\)[^}]*background:\s*var\(--surface-raised\)/s,
    );
  });

  it("does not give non-interactive metric tiles a hover affordance", () => {
    expect(metricTile).not.toContain(".metric-tile:hover");
  });

  it("rounds progress and arbitration containers with the shared scale", () => {
    expect(progress).toMatch(
      /\.app-progress[\s\S]*?border-radius:\s*var\(--radius-full\)/,
    );
    expect(arbitration).toMatch(
      /\.ballot-section,[\s\S]*?border-radius:\s*var\(--radius-md\)/,
    );
    expect(arbitration).toMatch(
      /\.judgment-card\s*\{[^}]*border-radius:\s*var\(--radius-md\)/s,
    );
  });

  it("keeps page radii on the token scale", () => {
    for (const [name, source] of [
      ["LlmConfigsPage", llmConfigs],
      ["DashboardPage", dashboard],
      ["RoundCreateWizard", roundCreate],
      ["ArbitrationPage", arbitration],
    ] as const) {
      expect(source, name).not.toMatch(/border-radius:\s*(?:2|4)px/);
    }
  });
});
