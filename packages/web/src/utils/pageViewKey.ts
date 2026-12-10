/** Identity for the routed page: changing project (or round) must remount the
 *  page so setup-time data loaders cannot keep serving the previous scope. */
export function pageViewKey(params: {
  id?: string | string[];
  roundId?: string | string[];
}): string {
  const single = (value: string | string[] | undefined): string =>
    Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  return `${single(params.id)}:${single(params.roundId)}`;
}
