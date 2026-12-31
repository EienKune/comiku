const tile = 120;
const gap = 6;
const limit = 512 * 1024;

// Resolve the frozen identity at send time. Neither image bytes nor OneBot
// instructions belong in a catalog, route, event or delivery snapshot.
function icon(person: unknown): string | null {
  if (!person || typeof person !== "object") return null;
  const { originalEntryId: id, avatarUrl } = person as Record<string, unknown>;
  if (typeof id === "number" && Number.isSafeInteger(id) && id > 0)
    return `https://schaledb.com/images/student/icon/${id}.webp`;
  if (id !== null || typeof avatarUrl !== "string" || avatarUrl.length > 2048)
    return null;
  const url = new URL(avatarUrl);
  if (
    url.origin !== "https://static.kivo.wiki" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith("/images/students/") ||
    !/\.(?:png|jpe?g|webp)$/i.test(url.pathname)
  )
    return null;
  return url.href;
}

async function readImage(
  url: string,
  signal: AbortSignal,
  fetcher: typeof fetch,
) {
  const response = await fetcher(url, {
    signal,
    redirect: "error",
    credentials: "omit",
  });
  if (
    response.status !== 200 ||
    !response.body ||
    !/^image\/(?:png|jpeg|webp)(?:;|$)/i.test(
      response.headers.get("content-type") ?? "",
    ) ||
    Number(response.headers.get("content-length")) > limit
  ) {
    void response.body?.cancel().catch(() => {});
    throw new Error("birthday_icon_unavailable");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error("birthday_icon_too_large");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks, bytes);
  const type = data.subarray(0, 4).toString("hex");
  if (
    type !== "89504e47" &&
    !type.startsWith("ffd8ff") &&
    !(type === "52494646" && data.toString("ascii", 8, 12) === "WEBP")
  )
    throw new Error("birthday_icon_invalid");
  return data;
}

/** One optional JPEG. Preserve the exact order of the names; partial rows
 * could associate a face with the wrong student, so omit the whole row on failure. */
export async function birthdayAvatarStrip(
  snapshot: unknown,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Buffer | null> {
  if (!snapshot || typeof snapshot !== "object" || signal.aborted) return null;
  const { kind, people, count } = snapshot as Record<string, unknown>;
  if (
    kind !== "birthday_digest" ||
    !Array.isArray(people) ||
    people.length !== count ||
    !people.length ||
    people.length > 4
  )
    return null;
  const stop = new AbortController();
  try {
    const urls = people.map(icon);
    if (urls.includes(null)) return null;
    const combined = AbortSignal.any([signal, stop.signal]);
    const { default: sharp } = await import("sharp");
    combined.throwIfAborted();
    const images = await Promise.all(
      urls.map(async (url, index) => {
        const data = await readImage(url!, combined, fetcher);
        combined.throwIfAborted();
        const input = await sharp(data, { limitInputPixels: 4_000_000 })
          .resize(tile, tile, { fit: "cover" })
          .png()
          .toBuffer();
        return { input, left: index * (tile + gap), top: 0 };
      }),
    );
    combined.throwIfAborted();
    return await sharp({
      create: {
        width: images.length * (tile + gap) - gap,
        height: tile,
        channels: 3,
        background: "#f3f7fb",
      },
    })
      .composite(images)
      .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
      .toBuffer();
  } catch {
    return null;
  } finally {
    stop.abort();
  }
}
