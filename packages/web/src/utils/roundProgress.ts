interface RoundWithPairCounts {
  pairCounts: Record<string, number>;
}

export function roundProgress(round: RoundWithPairCounts): {
  percent: number;
  total: number;
} {
  const counts = round.pairCounts ?? {};
  const total =
    (counts.pending ?? 0) +
    (counts.rating ?? 0) +
    (counts.arbitration ?? 0) +
    (counts.invalidated ?? 0) +
    (counts.finalized ?? 0);
  const percent = total === 0 ? 0 : Math.round(((counts.finalized ?? 0) / total) * 100);
  return { percent, total };
}
