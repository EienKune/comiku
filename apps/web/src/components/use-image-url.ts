import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@comiku/api-client";
import { isDisplayableImageUrl } from "./media-url";
import { useAccount } from "../features/account/account-context";

type ImageUrl = components["schemas"]["ImageUrlDto"];
export function imageUrlPollInterval(
  data:
    | (Pick<ImageUrl, "status" | "expiresInSeconds"> & { url?: string | null })
    | undefined,
  count: number,
) {
  if (!data || (data.status === "failed" && !isDisplayableImageUrl(data.url)))
    return false;
  if (data.status === "queued" || data.status === "processing")
    return count < 12 ? 2_000 : false;
  return data.expiresInSeconds > 0
    ? Math.max(1_000, (data.expiresInSeconds - 30) * 1_000)
    : false;
}

export function useImageUrlState(
  key: readonly unknown[],
  load: () => Promise<ImageUrl>,
  enabled = true,
) {
  const user = useAccount();
  const queryClient = useQueryClient();
  const queryKey = [...key, user.id];
  const query = useQuery({
    queryKey,
    queryFn: load,
    enabled,
    staleTime: (query) =>
      Math.max(0, ((query.state.data?.expiresInSeconds ?? 0) - 30) * 1_000),
    refetchInterval: (query) =>
      query.state.error
        ? false
        : imageUrlPollInterval(query.state.data, query.state.dataUpdateCount),
  });
  return {
    query,
    pollExhausted: () => {
      const count = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      return !query.isFetching && !imageUrlPollInterval(query.data, count);
    },
  };
}

export function useImageUrl(
  key: readonly unknown[],
  load: () => Promise<ImageUrl>,
  enabled = true,
) {
  return useImageUrlState(key, load, enabled).query;
}
