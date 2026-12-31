import { useWorkImageUrl } from "./use-work-image-url";
import { useState, type ReactNode } from "react";
import { ImageIcon } from "lucide-react";
import { Link } from "react-router";
import { Badge, Surface } from "../../components/ui";
import { isDisplayableImageUrl } from "../../components/media-url";
import { ImageLightbox } from "../../components/ImageLightbox";
import { sourceLanguageLabels } from "./author-labels";
import { client, unwrap } from "../account/api";
import {
  type Work,
  workDisplayTitle,
  dateTime,
  compactDateTime,
  useApiQuery,
} from "./workspace-data";
import {
  WorkflowBadge,
  ReviewBadge,
  TranslationAttentionBadge,
} from "./WorkspaceShared";

function WorkCover({ work }: { work: Work }) {
  const [open, setOpen] = useState(false);
  const query = useWorkImageUrl(work.id, work.coverImageId);
  const safe = isDisplayableImageUrl(query.data?.url);
  return (
    <>
      <button
        type="button"
        className="workspace-work-cover workspace-cover-button"
        aria-label={`查看 ${workDisplayTitle(work)} 的大图`}
        onClick={() => setOpen(true)}
      >
        {safe ? (
          <img src={query.data!.url!} alt="" loading="lazy" />
        ) : (
          <ImageIcon aria-hidden="true" />
        )}
        <span>{work.imageCount} 页</span>
      </button>
      {open && (
        <WorkLightbox
          work={work}
          thumbnailSrc={safe ? (query.data?.url ?? undefined) : undefined}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function WorkLightbox({
  work,
  thumbnailSrc,
  onClose,
}: {
  work: Work;
  thumbnailSrc?: string;
  onClose: () => void;
}) {
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const detail = useApiQuery(["work-lightbox", work.id], async () =>
    unwrap(
      await client.GET("/api/works/{id}", {
        params: { path: { id: work.id } },
      }),
    ),
  );
  const lightboxImage = detail.data?.images[lightboxIndex];
  const lightboxQuery = useWorkImageUrl(work.id, lightboxImage?.id, "original");
  return (
    <ImageLightbox
      src={
        isDisplayableImageUrl(lightboxQuery.data?.url)
          ? lightboxQuery.data!.url
          : undefined
      }
      alt={`${workDisplayTitle(work)} 第 ${lightboxIndex + 1} 页`}
      index={lightboxIndex}
      count={detail.data?.images.length ?? work.imageCount}
      thumbnailSrc={lightboxIndex === 0 ? thumbnailSrc : undefined}
      loading={
        detail.isPending || (Boolean(lightboxImage) && lightboxQuery.isPending)
      }
      onClose={onClose}
      onPrevious={
        lightboxIndex > 0
          ? () => setLightboxIndex((value) => value - 1)
          : undefined
      }
      onNext={
        lightboxIndex < (detail.data?.images.length ?? work.imageCount) - 1
          ? () => setLightboxIndex((value) => value + 1)
          : undefined
      }
    />
  );
}

export function WorkCard({
  work,
  compact = false,
  selectionMode = false,
  selected = false,
  selectionEligible = true,
  onToggleSelected,
  actions,
}: {
  work: Work;
  compact?: boolean;
  selectionMode?: boolean;
  selected?: boolean;
  selectionEligible?: boolean;
  onToggleSelected?: () => void;
  actions?: ReactNode;
}) {
  return (
    <Surface className={`workspace-work-card${selected ? " is-selected" : ""}`}>
      <WorkCover work={work} />
      <div className="workspace-card-body">
        <div className="workspace-card-title">
          <div>
            <span>
              #{work.workNumber} · {work.authorName}
            </span>
            <h2>
              <Link to={`/works/${work.id}`}>{workDisplayTitle(work)}</Link>
            </h2>
          </div>
          {selectionMode && (
            <label className="account-checkbox workspace-work-select">
              <input
                type="checkbox"
                checked={selected}
                disabled={!selectionEligible}
                onChange={onToggleSelected}
              />
              选择
            </label>
          )}
        </div>
        <div className="workspace-tags">
          <WorkflowBadge value={work.workflowStatus} />
          {(!compact || work.reviewStatus !== "normal") && (
            <ReviewBadge value={work.reviewStatus} />
          )}
          <Badge>{sourceLanguageLabels[work.sourceLanguage]}</Badge>
          {work.collaborationMode === "multi" && (
            <Badge tone="info">多人</Badge>
          )}
          <TranslationAttentionBadge work={work} />
        </div>
        <footer>
          <span>{work.participantCount} 人参与</span>
          <time dateTime={work.updatedAt} title={dateTime(work.updatedAt)}>
            {compact
              ? compactDateTime(work.updatedAt)
              : dateTime(work.updatedAt)}
          </time>
        </footer>
        {actions}
      </div>
    </Surface>
  );
}
