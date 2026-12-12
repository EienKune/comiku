/** Keep short page lists explicit. Compact long consecutive runs without dropping gaps. */
export function pageRanges(numbers: readonly number[]) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    const end = sorted[i];
    parts.push(
      end === start
        ? String(start)
        : end === start + 1
          ? `${start}、${end}`
          : `${start}–${end}`,
    );
  }
  return parts.join("、");
}
