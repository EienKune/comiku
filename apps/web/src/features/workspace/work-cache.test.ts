import { afterEach, expect, test } from "vitest";
import { queryClient } from "../account/api";
import { QueryObserver } from "@tanstack/react-query";
import { refreshTypesetWork } from "./typeset-batch-api";
import { invalidateWorkViews } from "./work-cache";
afterEach(() => queryClient.clear());
test("work mutations refresh series, albums, contributions and dashboard, leaving unrelated work details alone", async () => {
  const keys = [
    ["works", "album"],
    ["works", "member"],
    ["dashboard"],
    ["dashboard-works", "member"],
    ["work-series", "detail", "series"],
    ["contributions", "member"],
    ["contribution-details", "member"],
    ["work", "changed"],
  ];
  const other = ["work", "other"];
  for (const key of [...keys, other])
    queryClient.setQueryData(key, { cached: true });
  await invalidateWorkViews("changed");
  for (const key of keys)
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
});

test.each([true, false])(
  "typeset refresh never re-fetches the obsolete revision when the detail changed (%s)",
  async (changed) => {
    const calls: string[] = [];
    const observe = (key: readonly unknown[], revision: number) => {
      queryClient.setQueryData(key, { revision: 7 });
      return new QueryObserver(queryClient, {
        queryKey: key,
        staleTime: Infinity,
        queryFn: async () => {
          calls.push(String(key[0]));
          return { revision };
        },
      }).subscribe(() => {});
    };
    const stop = [
      observe(["work", "w"], changed ? 8 : 7),
      observe(["typeset-collaboration", "w", 7], 8),
      observe(["publishing", "w", 7], 8),
      observe(["typeset-versions", "w"], 8),
      observe(["work", "other"], 7),
    ];
    try {
      await refreshTypesetWork("w");
      expect(calls.sort()).toEqual(
        changed
          ? ["typeset-versions", "work"]
          : ["publishing", "typeset-collaboration", "typeset-versions", "work"],
      );
    } finally {
      stop.forEach((fn) => fn());
    }
  },
);
