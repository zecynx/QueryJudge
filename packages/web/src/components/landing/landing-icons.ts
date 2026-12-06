export const LANDING_ICON_NAMES = [
  "chart-question",
  "clock-coin",
  "split-check",
  "plug",
  "layers",
  "gavel",
  "cascade",
  "twin-model",
  "handoff",
  "two-users",
  "gate-check",
  "star-pulse",
  "blind-eye",
  "sample-grid",
  "model-stack",
  "recycle",
  "api",
  "report",
] as const;

export type LandingIconName = (typeof LANDING_ICON_NAMES)[number];
