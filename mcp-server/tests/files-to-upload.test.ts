import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { readFilesToUpload } from "../files-to-upload";

const MAX_BYTES = 10 * 1024 * 1024;
const SECRET = "content that must not leave";

const { platform: realPlatform } = process;
const setPlatform = (value: string) =>
  Object.defineProperty(process, "platform", { value });

let root: string;
let allowed: string;
let outside: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "upload-")));
  allowed = path.join(root, "allowed");
  outside = path.join(root, "outside");
  await fs.mkdir(path.join(allowed, "sub"), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(allowed, "a.txt"), "A");
  await fs.writeFile(path.join(allowed, "sub", "b.PDF"), "B");
  await fs.writeFile(path.join(outside, "b.PDF"), SECRET);
  process.env.UPLOAD_FOLDERS = allowed;
});

afterEach(async () => {
  mock.restoreAll();
  setPlatform(realPlatform);
  delete process.env.UPLOAD_FOLDERS;
  await fs.rm(root, { recursive: true });
});

const decode = (data: string) => Buffer.from(data, "base64").toString();

async function getRefusal(file: string): Promise<string> {
  const error: Error = await readFilesToUpload([file]).then(
    (files) => assert.fail(`was read: ${decode(files[0].data)}`),
    (error) => error
  );
  assert.doesNotMatch(error.message, /ENOENT|EACCES|ELOOP/);
  // The path itself is in the message, and all else must be the same
  return error.message.replace(JSON.stringify(file), "<path>");
}

const REFUSAL = /^<path> cannot be sent\./;

test("reads files with what a page may know about them", async () => {
  const file = path.join(allowed, "sub", "b.PDF");
  await fs.utimes(file, 1_700_000_000, 1_700_000_000);
  await fs.writeFile(path.join(allowed, "no-type"), "");
  const files = await readFilesToUpload([
    file,
    path.join(allowed, "sub", "..", "a.txt"),
    path.join(allowed, "no-type"),
  ]);
  assert.deepEqual(files[0], {
    name: "b.PDF",
    type: "application/pdf",
    lastModified: 1_700_000_000_000,
    data: Buffer.from("B").toString("base64"),
    size: 1,
  });
  assert.deepEqual(
    files.slice(1).map(({ name, type, size }) => [name, type, size]),
    [
      ["a.txt", "text/plain", 1],
      ["no-type", "", 0],
    ]
  );
  assert.ok(!JSON.stringify(files).includes(root));
});

test("reads nothing until the user names a folder", async () => {
  for (const folders of [
    undefined,
    "",
    path.delimiter,
    "relative",
    ".",
    path.join(root, "missing"),
  ]) {
    if (folders === undefined) {
      delete process.env.UPLOAD_FOLDERS;
    } else {
      process.env.UPLOAD_FOLDERS = folders;
    }
    await assert.rejects(
      readFilesToUpload([path.join(allowed, "a.txt")]),
      /named no folder.*UPLOAD_FOLDERS.*absolute paths.*restart the server/
    );
  }
});

test("accepts several folders, and links as their names", async () => {
  const link = path.join(root, "link");
  await fs.symlink(outside, link);
  process.env.UPLOAD_FOLDERS = [allowed, link].join(path.delimiter);
  const files = await readFilesToUpload([
    path.join(allowed, "a.txt"),
    path.join(link, "b.PDF"),
    path.join(outside, "b.PDF"),
  ]);
  assert.deepEqual(
    files.map(({ data }) => decode(data)),
    ["A", SECRET, SECRET]
  );
});

test("accepts the folders that the Claude Desktop extension gives as arguments", async () => {
  delete process.env.UPLOAD_FOLDERS;
  const file = path.join(allowed, "a.txt");
  const { argv } = process;
  try {
    process.argv = [...argv.slice(0, 2), allowed];
    assert.equal((await readFilesToUpload([file])).length, 1);
    process.argv = [...argv.slice(0, 2), "${user_config.upload_folders}"];
    await assert.rejects(readFilesToUpload([file]), /named no folder/);
  } finally {
    process.argv = argv;
  }
});

test("refuses what is out of the folders, whether it exists or not", async () => {
  const links = {
    file: path.join(outside, "b.PDF"),
    folder: outside,
    dangling: path.join(outside, "missing"),
    loop: path.join(allowed, "loop"),
  };
  for (const [name, target] of Object.entries(links)) {
    await fs.symlink(target, path.join(allowed, name));
  }
  await fs.mkdir(`${allowed}-2`);
  await fs.writeFile(path.join(`${allowed}-2`, "a.txt"), SECRET);

  const refusals = [];
  for (const file of [
    path.join(outside, "b.PDF"),
    path.join(outside, "missing"),
    path.join(`${allowed}-2`, "a.txt"),
    `${allowed}/../outside/b.PDF`,
    `${allowed}/../outside/missing`,
    path.join(allowed, "file"),
    path.join(allowed, "dangling"),
    path.join(allowed, "loop"),
    path.join(allowed, "folder", "b.PDF"),
    path.join(allowed, "folder", "missing"),
    path.join(allowed, "folder"),
    path.join(allowed, "missing"),
    path.join(allowed, "a.txt", "missing"),
    path.join(allowed, "a.txt\0"),
    path.relative(process.cwd(), path.join(allowed, "a.txt")),
    allowed,
    root,
    "/",
  ]) {
    refusals.push(await getRefusal(file));
  }
  assert.match(refusals[0], REFUSAL);
  assert.deepEqual(new Set(refusals).size, 1);
});

test("does not look at what is out of the folders", async () => {
  const realpath = mock.method(fs, "realpath");
  const open = mock.method(fs, "open");
  await getRefusal(path.join(outside, "b.PDF"));
  assert.deepEqual(
    realpath.mock.calls.map((call) => call.arguments[0]),
    [allowed]
  );
  await fs.symlink(outside, path.join(allowed, "folder"));
  await getRefusal(path.join(allowed, "folder", "b.PDF"));
  assert.equal(open.mock.callCount(), 0);
});

test("refuses hidden files, by their name or by where a link leads", async () => {
  await fs.mkdir(path.join(allowed, ".git"));
  for (const file of [".env", ".git/config"]) {
    await fs.writeFile(path.join(allowed, file), SECRET);
  }
  await fs.symlink(path.join(allowed, ".env"), path.join(allowed, "env"));
  await fs.symlink(path.join(allowed, ".git"), path.join(allowed, "git"));
  await fs.symlink(path.join(allowed, "a.txt"), path.join(allowed, ".a"));
  for (const file of [".env", ".git/config", "env", "git/config", ".a"]) {
    assert.match(await getRefusal(path.join(allowed, file)), REFUSAL);
  }

  // The user named that one
  process.env.UPLOAD_FOLDERS = path.join(allowed, ".git");
  const [file] = await readFilesToUpload([path.join(allowed, ".git/config")]);
  assert.equal(file.name, "config");
});

test("refuses what is not a regular file", async () => {
  assert.match(await getRefusal(path.join(allowed, "sub")), REFUSAL);
  const pipe = path.join(allowed, "pipe");
  execFileSync("mkfifo", [pipe]);
  assert.match(await getRefusal(pipe), REFUSAL);
});

test("sends 10 MB in total at most", async () => {
  const [half, other] = ["half", "other"].map((name) =>
    path.join(allowed, name)
  );
  await fs.writeFile(half, "");
  await fs.truncate(half, MAX_BYTES / 2);
  await fs.writeFile(other, "");
  await fs.truncate(other, MAX_BYTES / 2);
  const files = await readFilesToUpload([half, other]);
  assert.equal(files[0].size + files[1].size, MAX_BYTES);

  await fs.truncate(other, MAX_BYTES / 2 + 1);
  await assert.rejects(readFilesToUpload([half, other]), /10 MB in total/);
  const huge = path.join(allowed, "huge");
  await fs.writeFile(huge, "");
  await fs.truncate(huge, 2 ** 40);
  await assert.rejects(readFilesToUpload([huge]), /10 MB in total/);
});

// Without /proc, the opened file is compared with the one that has the name
for (const platform of new Set([process.platform, "darwin"])) {
  // Right after the check, a folder or the file gives way to a link
  const swaps = {
    folder: async () => {
      await fs.rename(path.join(allowed, "sub"), path.join(allowed, "old"));
      await fs.symlink(outside, path.join(allowed, "sub"));
    },
    file: async () => {
      await fs.rm(path.join(allowed, "sub", "b.PDF"));
      await fs.symlink(
        path.join(outside, "b.PDF"),
        path.join(allowed, "sub", "b.PDF")
      );
    },
  };
  for (const [name, swap] of Object.entries(swaps)) {
    test(`does not follow a ${name} swapped after the check, on ${platform}`, async () => {
      setPlatform(platform);
      const { open } = fs;
      const opening = mock.method(
        fs,
        "open",
        async (...options: Parameters<typeof open>) => {
          await swap();
          return open(...options);
        }
      );
      const file = path.join(allowed, "sub", "b.PDF");
      assert.match(await getRefusal(file), REFUSAL);
      assert.equal(opening.mock.callCount(), 1);
    });
  }

  test(`reads the file that it opened, even if another takes its name, on ${platform}`, async () => {
    setPlatform(platform);
    const file = path.join(allowed, "sub", "b.PDF");
    const { open } = fs;
    mock.method(fs, "open", async (...options: Parameters<typeof open>) => {
      const handle = await open(...options);
      const { readFile } = handle;
      handle.readFile = (async () => {
        await swaps.file();
        return readFile.call(handle);
      }) as typeof readFile;
      return handle;
    });
    const [{ data }] = await readFilesToUpload([file]);
    assert.equal(decode(data), "B");
  });
}
