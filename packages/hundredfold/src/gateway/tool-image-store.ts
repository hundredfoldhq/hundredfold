import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { extensionForImageMime, type ToolImage, type ToolImageRef } from "../shared/tool-images.js";
import { insertFile } from "../sessions/registry.js";
import { claimUniqueUploadPath, uploadDir } from "./files.js";

/**
 * Store the pictures a tool call returned as files in the session's upload directory and
 * describe each for the call's card. They are served by `GET /api/files/:id` like any
 * other attachment: to a signed-in reader, by id, never by path.
 *
 * Best effort per picture: one that cannot be written is logged and left out, and never
 * costs the call its card or the turn its stream.
 */
export function storeToolImages(sessionId: string, images: readonly ToolImage[]): ToolImageRef[] {
  const refs: ToolImageRef[] = [];
  for (const image of images) {
    let storagePath: string | undefined;
    try {
      const bytes = Buffer.from(image.data, "base64");
      const dir = uploadDir(sessionId);
      fs.mkdirSync(dir, { recursive: true });
      storagePath = claimUniqueUploadPath(dir, `tool-image.${extensionForImageMime(image.mimeType)}`);
      fs.writeFileSync(storagePath, bytes);
      const name = path.basename(storagePath);
      const meta = insertFile({
        id: crypto.randomUUID(),
        filename: name,
        size: bytes.length,
        mimetype: image.mimeType,
        path: storagePath,
      });
      refs.push({ url: `/api/files/${meta.id}`, name, mimeType: image.mimeType, size: bytes.length });
    } catch (err) {
      // A failed write leaves the claimed placeholder behind with no registry row; drop it.
      if (storagePath) fs.rmSync(storagePath, { force: true });
      logger.warn(`Failed to store a tool-call image for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return refs;
}
