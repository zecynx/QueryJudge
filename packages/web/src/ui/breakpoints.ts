export const BREAKPOINT = { phoneMax: 639, tabletMax: 959, laptopMax: 1279 } as const;

export const MEDIA_QUERY = {
  phone: `(max-width: ${BREAKPOINT.phoneMax}px)`,
  compact: `(max-width: ${BREAKPOINT.tabletMax}px)`,
  laptop: `(max-width: ${BREAKPOINT.laptopMax}px)`,
} as const;
