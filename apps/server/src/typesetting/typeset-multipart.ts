import { PayloadTooLargeException } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { Readable } from "node:stream";
import {
  TYPESET_IMAGE_MAX_FILES,
  TYPESET_IMAGE_MAX_FILE_BYTES,
  TYPESET_IMAGE_MAX_TOTAL_BYTES,
} from "./typeset-image-upload.js";

/** Multer's per-file limit alone would allow count × file size to accumulate before validation. */
export function boundedTypesetStorage(
  maxBytes = TYPESET_IMAGE_MAX_TOTAL_BYTES,
) {
  const received = new WeakMap<object, number>();
  return {
    _handleFile(
      req: object,
      file: { stream: Readable },
      done: (
        error: Error | null,
        result?: { buffer: Buffer; size: number },
      ) => void,
    ) {
      const chunks: Buffer[] = [];
      let size = 0,
        rejected = false;
      file.stream.on("data", (chunk: Buffer) => {
        if (rejected) return;
        const total = (received.get(req) ?? 0) + chunk.length;
        received.set(req, total);
        if (total > maxBytes) {
          rejected = true;
          chunks.length = 0;
          done(new PayloadTooLargeException("单次上传总量不能超过 250 MiB"));
          return;
        }
        size += chunk.length;
        chunks.push(chunk);
      });
      file.stream.once("end", () => {
        if (!rejected)
          done(null, { buffer: Buffer.concat(chunks, size), size });
      });
    },
    _removeFile(
      _req: object,
      file: { buffer?: Buffer },
      done: (error: null) => void,
    ) {
      delete file.buffer;
      done(null);
    },
  };
}

export const TypesetFiles = FilesInterceptor("files", TYPESET_IMAGE_MAX_FILES, {
  storage: boundedTypesetStorage(),
  limits: {
    files: TYPESET_IMAGE_MAX_FILES,
    fileSize: TYPESET_IMAGE_MAX_FILE_BYTES,
    fields: 12,
    fieldSize: 64 * 1024,
  },
});
