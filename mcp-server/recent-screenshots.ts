/**
 * Keeps the last screenshots for a while, so that one can be given to a page: always an image that
 * the assistant got, never a new one that nobody saw. They only live in the memory of this server.
 */
import { randomBytes } from "node:crypto";
import { type FileToUpload, MAX_TOTAL_BYTES } from "./files-to-upload";

const MAX_COUNT = 10;
export const KEPT_MINUTES = 10;

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
};

interface Screenshot {
  data: string;
  mimeType: string;
  lastModified: number;
}

export class RecentScreenshots {
  private readonly byId = new Map<string, Screenshot>();

  /**
   * @param data In base64
   * @returns The ID of the image. It is random: after a restart of the server, an old one must not
   * stand for another image.
   */
  keep(data: string, mimeType: string): string {
    const id = randomBytes(6).toString("hex");
    this.byId.set(id, { data, mimeType, lastModified: Date.now() });
    setTimeout(() => this.byId.delete(id), KEPT_MINUTES * 60 * 1000).unref();
    for (const oldId of [...this.byId.keys()].slice(0, -MAX_COUNT)) {
      this.byId.delete(oldId);
    }
    return id;
  }

  /**
   * @param name That of the file, without its extension
   */
  getFile(id: string, name: string): FileToUpload {
    const screenshot = this.byId.get(id);
    if (!screenshot) {
      throw new Error(
        `This server has no screenshot ${JSON.stringify(id)}: it only keeps the last ${MAX_COUNT}, for ${KEPT_MINUTES} minutes. Take it again with capture-tab-screenshot, then use its new ID.`
      );
    }
    const { data, mimeType, lastModified } = screenshot;
    const size = Buffer.byteLength(data, "base64");
    if (size > MAX_TOTAL_BYTES) {
      throw new Error(
        `That screenshot is larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB, which is the most that can be sent at once. Take it again as a jpeg, with a lower scale, or of a region only.`
      );
    }
    return {
      name: `${name}${EXTENSIONS[mimeType] ?? ""}`,
      type: mimeType,
      lastModified,
      data,
      size,
    };
  }
}
