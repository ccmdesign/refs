import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { boardsContainingRef } from "./board.ts";
import { embedOf } from "./embed.ts";
import { rebuildBoardOutput } from "./output.ts";
import { trashDir } from "./paths.ts";
import { getRef, setVideoMeta } from "./ref.ts";
import type { RefData } from "./types.ts";
import { atomicWriteSync, isHttpUrl } from "./util.ts";

// A link ref can carry a cover: one picture, kept as the ref's `poster`. It
// comes with a dragged picture or from an agent, for pages the app cannot read.

const TIMEOUT_MS = 30_000;
const MAX_WIDTH = 1600;

export type Cover = { jpeg: Buffer; width: number; height: number };

/** Reads a picture from an address or a file. A GIF gives its first frame. */
export async function loadCover(from: string): Promise<Cover> {
  let input: Buffer;
  if (isHttpUrl(from)) {
    const res = await fetch(from, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Failed to fetch cover: ${res.status}`);
    }
    input = Buffer.from(await res.arrayBuffer());
  } else {
    if (!existsSync(from)) throw new Error(`Cover not found: ${from}`);
    input = readFileSync(from);
  }
  try {
    const { data, info } = await sharp(input)
      .rotate()
      .resize({ width: MAX_WIDTH, withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    return { jpeg: data, width: info.width, height: info.height };
  } catch {
    throw new Error(`Cover is not a picture: ${from}`);
  }
}

/** Gives a link ref this cover, in place of any earlier one. Other refs already have a picture. */
export async function setCover(lib: string, id: string, cover: Cover): Promise<RefData> {
  const ref = getRef(lib, id);
  if (ref.file || embedOf(ref)) throw new Error("Only a link ref can have a cover");
  const rel = `files/${id.slice(0, 2)}/${id}.poster.jpg`;
  const abs = join(lib, rel);
  if (existsSync(abs)) {
    mkdirSync(trashDir(lib), { recursive: true });
    renameSync(abs, join(trashDir(lib), `${id}.${Date.now()}.poster.jpg`));
  }
  atomicWriteSync(abs, cover.jpeg);
  const thumbs = join(lib, ".cache", "thumbs");
  for (const name of existsSync(thumbs) ? readdirSync(thumbs) : []) {
    if (name.startsWith(`${id}-`)) rmSync(join(thumbs, name), { force: true });
  }
  const updated = setVideoMeta(lib, id, { poster: rel, width: cover.width, height: cover.height });
  for (const board of boardsContainingRef(lib, id)) await rebuildBoardOutput(lib, board);
  return updated;
}
