import { useImageVisibility } from "../../components/use-image-visibility";
import { useWorkImageUrl } from "./use-work-image-url";
import { useState } from "react";
import type { components } from "@comiku/api-client";
import { ImageIcon } from "lucide-react";
import { isDisplayableImageUrl } from "../../components/media-url";
import { ImageLightbox } from "../../components/ImageLightbox";

export function WorkImage({
  workId,
  image,
  images,
  index,
}: {
  workId: string;
  image: components["schemas"]["WorkImageDto"];
  images: components["schemas"]["WorkImageDto"][];
  index: number;
}) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const { ref, visible } = useImageVisibility<HTMLButtonElement>();
  const query = useWorkImageUrl(workId, image.id, "thumbnail", visible);
  const lightboxImage =
    lightboxIndex === null ? undefined : images[lightboxIndex];
  const lightboxQuery = useWorkImageUrl(workId, lightboxImage?.id, "original");
  const safe = isDisplayableImageUrl(query.data?.url);
  return (
    <>
      <button
        type="button"
        ref={ref}
        className="workspace-image-button"
        aria-label={`查看第 ${image.orderIndex + 1} 页大图`}
        onClick={() => setLightboxIndex(index)}
      >
        {safe ? (
          <img
            loading="lazy"
            src={query.data!.url!}
            alt={`第 ${image.orderIndex + 1} 页`}
          />
        ) : (
          <ImageIcon />
        )}
        <span>{image.orderIndex + 1}</span>
      </button>
      {lightboxIndex !== null && (
        <ImageLightbox
          src={
            isDisplayableImageUrl(lightboxQuery.data?.url)
              ? lightboxQuery.data!.url
              : undefined
          }
          alt={`作品第 ${lightboxIndex + 1} 页`}
          index={lightboxIndex}
          count={images.length}
          thumbnailSrc={
            lightboxIndex === index && isDisplayableImageUrl(query.data?.url)
              ? query.data!.url
              : undefined
          }
          loading={lightboxQuery.isPending}
          onClose={() => setLightboxIndex(null)}
          onPrevious={
            lightboxIndex > 0
              ? () => setLightboxIndex((value) => (value ?? 1) - 1)
              : undefined
          }
          onNext={
            lightboxIndex < images.length - 1
              ? () => setLightboxIndex((value) => (value ?? -1) + 1)
              : undefined
          }
        />
      )}
    </>
  );
}
