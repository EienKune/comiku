import { queryClient } from "../account/api";

/** All list projections of work status. The "works" prefix also covers the album. */
export const workViewPrefixes = [
  "works",
  "dashboard",
  "dashboard-works",
  "work-series",
  "series-available-works",
  "contributions",
  "contribution-details",
] as const;

/** Omit the id if the mutation already supplied a fresh detail. */
export async function invalidateWorkViews(
  workId?: string,
  cache = queryClient,
) {
  const pending = workViewPrefixes.map((prefix) =>
    cache.invalidateQueries({ queryKey: [prefix] }),
  );
  if (workId)
    pending.push(cache.invalidateQueries({ queryKey: ["work", workId] }));
  await Promise.all(pending);
}
