import { invalidateWorkViews } from "./work-cache";
import { queryClient } from "../account/api";

export async function refreshTypesetWork(workId: string, cache = queryClient) {
  const revision = () =>
    cache.getQueryData<{ revision: number }>(["work", workId])?.revision;
  const previous = revision();
  cache.removeQueries({
    queryKey: ["translation-editor", workId],
    exact: true,
  });

  // Revision-keyed panels mount a new query when the detail changes. Never
  // request a fresh copy of the outgoing revision as well.
  const panels = [
    ["typeset-collaboration", workId],
    ["publishing", workId],
  ];
  await Promise.all(
    panels.map((queryKey) =>
      cache.invalidateQueries({ queryKey, refetchType: "none" }),
    ),
  );
  await Promise.all([
    invalidateWorkViews(workId, cache),
    cache.invalidateQueries({ queryKey: ["typeset-versions", workId] }),
  ]);
  if (previous === revision()) {
    await Promise.all(
      panels.map((queryKey) =>
        cache.refetchQueries(
          { queryKey, type: "active" },
          { cancelRefetch: false },
        ),
      ),
    );
  }
}
