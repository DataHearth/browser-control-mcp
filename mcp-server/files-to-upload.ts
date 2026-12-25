/**
 * Reads the files that go to a website: only those of the folders that the user named, whatever
 * the assistant asks for.
 */
import type { UploadedFile } from "@browser-control-mcp/common";
import { constants, promises as fs } from "fs";
import * as path from "path";

export const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

// Web pages get the type that a browser would give, which they often check
const TYPES: Record<string, string> = {
  ".7z": "application/x-7z-compressed",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".css": "text/css",
  ".csv": "text/csv",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".epub": "application/epub+zip",
  ".gif": "image/gif",
  ".gz": "application/gzip",
  ".heic": "image/heic",
  ".htm": "text/html",
  ".html": "text/html",
  ".ics": "text/calendar",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".md": "text/markdown",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".rtf": "application/rtf",
  ".svg": "image/svg+xml",
  ".tar": "application/x-tar",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "text/xml",
  ".zip": "application/zip",
};

export interface FileToUpload extends UploadedFile {
  // In bytes
  size: number;
}

export async function readFilesToUpload(
  paths: string[]
): Promise<FileToUpload[]> {
  const folders = getUploadFolders();
  const realFolders = (
    await Promise.all(
      folders.map((folder) => fs.realpath(folder).catch(() => undefined))
    )
  ).filter((folder) => folder !== undefined);
  if (realFolders.length === 0) {
    throw new Error(
      "No file can be sent: the user named no folder that files may be sent from, or none that exists. To allow it, they can set the environment variable " +
        `UPLOAD_FOLDERS of this MCP server to the absolute paths of one or more folders, separated by "${path.delimiter}", ` +
        "or choose folders in the settings of the Claude Desktop extension, then restart the server."
    );
  }

  const files: FileToUpload[] = [];
  let remainingBytes = MAX_TOTAL_BYTES;
  for (const requested of paths) {
    const { content, lastModified } = await readFile(
      requested,
      folders,
      realFolders,
      remainingBytes
    );
    remainingBytes -= content.length;
    const name = path.basename(path.resolve(requested));
    files.push({
      name,
      type: TYPES[path.extname(name).toLowerCase()] ?? "",
      lastModified,
      data: content.toString("base64"),
      size: content.length,
    });
  }
  return files;
}

// The Claude Desktop extension gives them as arguments, since it can only expand a list of
// folders there. When the user chose none, the argument may be the name of the setting instead,
// which is no absolute path.
function getUploadFolders(): string[] {
  const { UPLOAD_FOLDERS = "" } = process.env;
  return [...UPLOAD_FOLDERS.split(path.delimiter), ...process.argv.slice(2)]
    .filter((folder) => path.isAbsolute(folder))
    .map((folder) => path.resolve(folder));
}

async function readFile(
  requested: string,
  folders: string[],
  realFolders: string[],
  maxBytes: number
): Promise<{ content: Buffer; lastModified: number }> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await openFile(requested, folders, realFolders);
    const stats = await handle?.stat();
    if (!handle || !stats?.isFile()) {
      throw createRefusal(requested, folders);
    }
    // Before the reading, for the memory, and after it, since the file may be growing
    const content =
      stats.size <= maxBytes ? await handle.readFile() : undefined;
    if (!content || content.length > maxBytes) {
      throw new Error(
        `The files are larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB in total, which is the most that can be sent at once`
      );
    }
    return { content, lastModified: Math.round(stats.mtimeMs) };
  } finally {
    await handle?.close();
  }
}

/**
 * Opens a file when it is in the folders, with every symbolic link resolved
 * @returns A Promise that resolves with undefined for any other path, whatever is there
 */
async function openFile(
  requested: string,
  folders: string[],
  realFolders: string[]
): Promise<fs.FileHandle | undefined> {
  const file = path.resolve(requested);
  if (
    !path.isAbsolute(requested) ||
    !isInFolders(file, [...folders, ...realFolders])
  ) {
    return undefined;
  }
  let handle: fs.FileHandle | undefined;
  try {
    const realFile = await fs.realpath(file);
    if (!isInFolders(realFile, realFolders)) {
      return undefined;
    }
    // Without O_NONBLOCK, opening a named pipe waits for someone to write in it
    handle = await fs.open(
      realFile,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    // A link may have replaced a part of the path since it was checked
    const openedFile = await locate(handle, file);
    if (openedFile !== undefined && isInFolders(openedFile, realFolders)) {
      return handle;
    }
  } catch {
    // An error would tell what exists where a link leads
  }
  await handle?.close();
  return undefined;
}

/**
 * Finds where an opened file is
 */
async function locate(
  handle: fs.FileHandle,
  file: string
): Promise<string | undefined> {
  if (process.platform === "linux") {
    return fs.readlink(`/proc/self/fd/${handle.fd}`);
  }
  const realFile = await fs.realpath(file);
  const [opened, found] = await Promise.all([
    handle.stat({ bigint: true }),
    fs.lstat(realFile, { bigint: true }),
  ]);
  return opened.dev === found.dev && opened.ino === found.ino
    ? realFile
    : undefined;
}

const isInFolders = (file: string, folders: string[]): boolean =>
  folders.some((folder) => {
    const relativePath = path.relative(folder, file);
    return (
      relativePath !== "" &&
      // On another drive of Windows
      !path.isAbsolute(relativePath) &&
      // Hidden files often hold secrets. This also stops "..".
      relativePath.split(path.sep).every((part) => !part.startsWith("."))
    );
  });

// The same in every case, so that it does not tell whether something exists out of the folders
const createRefusal = (requested: string, folders: string[]): Error =>
  new Error(
    `${JSON.stringify(requested)} cannot be sent. It must be the absolute path of an existing file, in one of the folders that the user named: ${folders.join(", ")}. ` +
      "Hidden files and folders, whose name starts with a dot, are refused, and so are links that lead out of these folders."
  );
