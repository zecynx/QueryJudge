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
  // The demo instance always offers the two role entries: logging in as a
  // role replaces any existing session, which is how visitors switch roles.
  if (input.demo) return { kind: "demo" };
  if (input.loggedIn) return { kind: "console" };
  if (input.needsSetup) return { kind: "setup" };
  return { kind: "login" };
}
