/**
 * The landing page's primary call-to-action, resolved from instance state:
 * the demo CTA only exists on the demo instance; self-hosted instances get
 * a plain login link — or the setup link while first-run setup is open.
 */
export type LandingCta =
  | { kind: "console" }
  | { kind: "demo" }
  | { kind: "setup" }
  | { kind: "login" };

export function resolveLandingCta(input: {
  loggedIn: boolean;
  demo: boolean;
  needsSetup: boolean;
}): LandingCta {
  if (input.loggedIn) return { kind: "console" };
  if (input.demo) return { kind: "demo" };
  if (input.needsSetup) return { kind: "setup" };
  return { kind: "login" };
}
