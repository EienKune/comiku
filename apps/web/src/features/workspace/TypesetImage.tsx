import type { components } from "@comiku/api-client";
import { useImageVisibility } from "../../components/use-image-visibility";
import { useState } from "react";
import { useImageUrlState } from "../../components/use-image-url";
import { isDisplayableImageUrl } from "../../components/media-url";
import { collaborationRequest } from "./collaboration-request";

type ImageUrl = components["schemas"]["ImageUrlDto"];

export function TypesetImage({
  path,
  alt,
  revision,
  sourceKey,
  onOpen,
}: {
  path: string;
  alt: string;
  revision?: number;
  sourceKey?: readonly unknown[];
  onOpen?: () => void;
}) {
  const { ref: frame, visible } = useImageVisibility<HTMLSpanElement>();
  const [broken, setBroken] = useState<string | null>(null);
  const { query, pollExhausted } = useImageUrlState(
    sourceKey ?? ["typeset-collaboration-image", path, revision],
    () => collaborationRequest<ImageUrl>(path),
    visible,
  );
  const data = query.data;
  const queued = data?.status === "queued" || data?.status === "processing";
  const url = data?.url;
  const failed =
    query.isError ||
    (!queued && !!data && (!isDisplayableImageUrl(url) || url === broken));
  const retry = (
    <button
      className="typeset-image-retry"
      type="button"
      aria-label={`重试加载${alt}`}
      disabled={query.isFetching}
      onClick={() => {
        void query.refetch().then((result) => {
          if (!result.isError) setBroken(null);
        });
      }}
    >
      重试加载
    </button>
  );
  const display =
    isDisplayableImageUrl(url) && !failed ? (
      <img src={url} loading="lazy" alt={alt} onError={() => setBroken(url)} />
    ) : (
      <span>{queued ? "生成缩略图中…" : "加载图片…"}</span>
    );
  return (
    <span className="typeset-image-frame" ref={frame}>
      {failed ? (
        retry
      ) : onOpen ? (
        <button
          type="button"
          aria-label={alt}
          className="typeset-collaboration-thumb"
          onClick={onOpen}
        >
          {display}
        </button>
      ) : (
        display
      )}
      {queued && !failed && pollExhausted() && (
        <span className="typeset-image-check">{retry}</span>
      )}
    </span>
  );
}
