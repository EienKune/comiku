/** Mirrors the per-work adoption limit. Upload bytes and work counts are separate bounds. */
export const MAX_TYPESET_IMAGES = 1_000;
export const MAX_TYPESET_BYTES = 1024 ** 3;

type ExistingImage = { id: string; workImageId: string | null; size: number };
type IncomingImage = { size: number; workImageId?: string; draftId?: string };

/** Count unchanged pages and supplements once, excluding the images being replaced. */
export function checkTypesetCapacity(
  existing: ExistingImage[],
  incoming: IncomingImage[],
) {
  const pages = new Set(incoming.map((image) => image.workImageId));
  const replacements = new Set(incoming.map((image) => image.draftId));
  const retained = existing.filter(
    (image) =>
      !replacements.has(image.id) &&
      !(image.workImageId && pages.has(image.workImageId)),
  );
  if (retained.length + incoming.length > MAX_TYPESET_IMAGES)
    throw new Error("完整成图不能超过 1,000 张");
  const total = [...retained, ...incoming].reduce(
    (sum, image) => sum + image.size,
    0,
  );
  if (total > MAX_TYPESET_BYTES)
    throw new Error("完整成图不能超过 1 GiB，请检查已保存的页面和补充图");
}
