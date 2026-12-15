import type { components } from "@comiku/api-client";
import { useQuery } from "@tanstack/react-query";

export type Candidate = components["schemas"]["CandidateDto"];

export type Work = components["schemas"]["WorkDto"];

export type WorkDetail = components["schemas"]["WorkDetailDto"];

export type WorkflowStatus = components["schemas"]["WorkflowStatus"];

export type ReviewStatus = components["schemas"]["ReviewStatus"];

type WorkStage = components["schemas"]["WorkStage"];

export type SourceLanguage = components["schemas"]["SourceLanguage"];

export function workDisplayTitle(work: Pick<Work, "workNumber" | "title">) {
  return work.title?.trim() || `#${work.workNumber} · 待定标题`;
}

export const coordinationStages = [
  "translate",
  "proofread",
  "typeset",
] as const satisfies readonly WorkStage[];

export type CoordinatedStage = (typeof coordinationStages)[number];

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
const compactDateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export function dateTime(value: string) {
  return dateTimeFormatter.format(new Date(value));
}
export function compactDateTime(value: string) {
  return compactDateTimeFormatter.format(new Date(value));
}

export function useApiQuery<T>(
  key: readonly unknown[],
  load: () => Promise<T>,
  enabled = true,
) {
  return useQuery({
    queryKey: key,
    queryFn: load,
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
}
