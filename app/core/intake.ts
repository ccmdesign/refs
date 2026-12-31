import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import sharp from "sharp";
import {
  ensureLibraryDirs,
  imageStoragePath,
  imageStorageRelative,
  refIdFromBuffer,
  refIdFromString,
  refYamlPath,
} from "./paths.ts";
import { IMAGE_EXTENSIONS, type RefData } from "./types.ts";
import { extensionFromPath, isHttpUrl } from "./util.ts";
import { atomicWriteSync } from "./util.ts";
import { stringifyRef } from "./yaml.ts";
import { addRefToBoard } from "./board.ts";
import { rebuildBoardOutput } from "./output.ts";
import { loadCover, setCover } from "./cover.ts";
import { parseEmbed, type Embed } from "./embed.ts";
import { fetchEmbedInfo, fetchEmbedStill } from "./embed-fetch.ts";
import { assertVideoSize, ensurePoster, isVideoExtension, probeVideo } from "./video.ts";

export type AddResult = {
  id: string;
  duplicate: boolean;
  ref: RefData;
};

export type AddOptions = {
  board?: string;
  note?: string;
  boardNote?: string;
  key?: boolean;
  tags?: string[];
  source?: string;
  title?: string;
  /** Address of the picture or video that was dragged, when the drag also carried a page link. */
  media?: string;
  /** A picture for a link ref: its address or a file. Replaces an earlier cover. */
  cover?: string;
};

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Last URL path segment without extension, decoded; hostname if path is empty. */
export function titleFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const segments = u.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      const decoded = decodeURIComponent(last);
      const dot = decoded.lastIndexOf(".");
      const base = dot > 0 ? decoded.slice(0, dot) : decoded;
      if (base) return base;
    }
    return u.hostname;
  } catch {
    return url;
  }
}

async function imageDimensions(
  buf: Buffer,
  ext: string,
): Promise<{ width: number; height: number; animated?: boolean }> {
  if (ext === "svg") {
    const text = buf.toString("utf8");
    const wm = text.match(/width=["']([^"']+)["']/i);
    const hm = text.match(/height=["']([^"']+)["']/i);
    const w = wm ? parseFloat(wm[1]) : 0;
    const h = hm ? parseFloat(hm[1]) : 0;
    return { width: w || 0, height: h || 0 };
  }
  const meta = await sharp(buf).metadata();
  const canMove = ext === "gif" || ext === "webp";
  return {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    animated: canMove ? (meta.pages ?? 1) > 1 : undefined,
  };
}

function parseTagsCsv(tags?: string): string[] | undefined {
  if (!tags) return undefined;
  const list = tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return list.length ? list : undefined;
}

type StoreMeta = { title: string; source?: string };

/** Stores an image or video by content hash and writes its ref file; an existing ref is reused. */
async function storeMedia(
  lib: string,
  buf: Buffer,
  ext: string,
  meta: StoreMeta,
  options: AddOptions,
): Promise<{ id: string; duplicate: boolean; ref: RefData }> {
  const video = isVideoExtension(ext);
  if (video) assertVideoSize(buf.length);
  const id = refIdFromBuffer(buf);
  const refPath = refYamlPath(lib, id);
  if (existsSync(refPath)) {
    const { readRefFile } = await import("./yaml.ts");
    return { id, duplicate: true, ref: readRefFile(refPath) };
  }
  const relFile = imageStorageRelative(id, ext);
  const absFile = imageStoragePath(lib, id, ext);
  await mkdir(dirname(absFile), { recursive: true });
  writeFileSync(absFile, buf);
  let ref: RefData = {
    id,
    file: relFile,
    title: meta.title,
    source: meta.source,
    note: options.note,
    tags: options.tags,
    added: todayDate(),
  };
  if (video) {
    const info = await probeVideo(absFile);
    ref = { ...ref, kind: "video", width: info.width, height: info.height, duration: info.duration };
  } else {
    const dims = await imageDimensions(buf, ext);
    ref.width = dims.width || undefined;
    ref.height = dims.height || undefined;
    if (dims.animated !== undefined) ref.animated = dims.animated;
  }
  if (!ref.source) delete ref.source;
  if (!ref.note) delete ref.note;
  atomicWriteSync(refPath, stringifyRef(ref));
  if (video) await ensurePoster(lib, ref);
  const { readRefFile } = await import("./yaml.ts");
  return { id, duplicate: false, ref: readRefFile(refPath) };
}

async function placeOnBoard(lib: string, id: string, options: AddOptions): Promise<void> {
  if (!options.board) return;
  addRefToBoard(lib, options.board, id, {
    note: options.boardNote,
    key: options.key,
  });
  await rebuildBoardOutput(lib, options.board);
}

function assertSupportedFile(ext: string): void {
  if (!IMAGE_EXTENSIONS.has(ext) && !isVideoExtension(ext)) {
    throw new Error(
      `Unsupported file type: ${ext || "(none)"}. Use an image or a video (mp4, webm, mov, m4v).`,
    );
  }
}

export async function addFromBuffer(
  lib: string,
  buf: Buffer,
  filename: string,
  options: AddOptions = {},
): Promise<AddResult> {
  ensureLibraryDirs(lib);
  const ext = extensionFromPath(filename);
  assertSupportedFile(ext);
  const result = await storeMedia(
    lib,
    buf,
    ext,
    { title: options.title || basename(filename, extname(filename)), source: options.source },
    options,
  );
  await placeOnBoard(lib, result.id, options);
  return result;
}

export async function addFromFile(
  lib: string,
  filePath: string,
  options: AddOptions = {},
): Promise<AddResult> {
  ensureLibraryDirs(lib);
  const ext = extensionFromPath(filePath);
  assertSupportedFile(ext);
  // Check the size before reading a large video into memory.
  if (isVideoExtension(ext)) assertVideoSize(statSync(filePath).size);
  const buf = readFileSync(filePath);
  const result = await storeMedia(
    lib,
    buf,
    ext,
    { title: options.title || basename(filePath, extname(filePath)), source: options.source },
    options,
  );
  await placeOnBoard(lib, result.id, options);
  return result;
}

function contentTypeIsImage(ct: string | null): boolean {
  if (!ct) return false;
  return ct.split(";")[0].trim().toLowerCase().startsWith("image/");
}

export async function addFromUrl(
  lib: string,
  url: string,
  options: AddOptions = {},
): Promise<AddResult> {
  ensureLibraryDirs(lib);
  if (!isHttpUrl(url)) throw new Error(`Invalid URL: ${url}`);

  url = projectUrl(url);

  const embed = parseEmbed(url);
  if (embed) return addEmbed(lib, embed, url, options);

  // A GIF or video dragged off a page often arrives as a link to the page
  // around it. Take the moving picture; any other drag is handled as before.
  if (options.media && options.media !== url) {
    const added = await addMoving(lib, options.media, url, options);
    if (added) return added;
  }

  const res = await fetch(url);
  if (!res.ok) {
    await res.body?.cancel();
    // The page exists but turns the app away (Behance does): keep the link. A
    // blocked picture or video still fails, since a link card would hide that.
    if (BLOCKED_STATUSES.has(res.status) && !isMediaAddress(url)) {
      return addLinkCard(lib, url, options.title ?? wordsFromUrl(url), options);
    }
    throw new Error(`Failed to fetch URL: ${res.status}`);
  }

  const ct = res.headers.get("content-type");
  const length = Number(res.headers.get("content-length"));
  if ((videoExtFromContentType(ct) ?? videoExtFromUrl(ct, url)) && length > 0) assertVideoSize(length);
  const buf = Buffer.from(await res.arrayBuffer());

  const videoExt = videoExtFromContentType(ct) ?? videoExtFromUrl(ct, url);
  if (videoExt) {
    const result = await storeMedia(
      lib,
      buf,
      videoExt,
      { title: options.title ?? titleFromUrl(url), source: options.source ?? url },
      options,
    );
    await placeOnBoard(lib, result.id, options);
    return result;
  }

  if (contentTypeIsImage(ct) || looksLikeImage(buf)) {
    const ext = extFromContentType(ct) || extFromBuffer(buf) || "jpg";
    if (!IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported image type from URL: ${ext}`);
    }
    const result = await storeMedia(
      lib,
      buf,
      ext,
      { title: options.title ?? titleFromUrl(url), source: options.source ?? url },
      options,
    );
    await placeOnBoard(lib, result.id, options);
    return result;
  }

  if (/html/i.test(ct ?? "")) {
    for (const media of movingMediaInPage(buf.toString("utf8"), res.url || url)) {
      const added = await addMoving(lib, media, url, options);
      if (added) return added;
    }
  }

  return addLinkCard(lib, url, options.title ?? titleFromUrl(url), options);
}

const BLOCKED_STATUSES = new Set([401, 403, 429, 451]);

function isMediaAddress(url: string): boolean {
  const ext = extensionFromPath(new URL(url).pathname);
  return IMAGE_EXTENSIONS.has(ext) || isVideoExtension(ext);
}

/** The address's last part as words: "/gallery/1/The-Sunset-Maker" gives "The Sunset Maker". */
function wordsFromUrl(url: string): string {
  const title = titleFromUrl(url);
  return title.replace(/[-_+\s]+/g, " ").trim() || title;
}

/**
 * One spelling per Behance project. Links in its lists carry a tracking code, and
 * each picture on a project page links to itself, so one project would be saved many times.
 */
function projectUrl(url: string): string {
  const u = new URL(url);
  const m = /(^|\.)behance\.net$/.test(u.hostname) && u.pathname.match(/^\/gallery\/\d+(\/[^/]+)?/);
  return m ? `https://www.behance.net${m[0]}` : url;
}

/** Saves an address as a link. Its cover is the one given, or the picture that was dragged. */
async function addLinkCard(
  lib: string,
  url: string,
  title: string,
  options: AddOptions,
): Promise<AddResult> {
  // A cover that was asked for must load; one that came with a drag is a bonus.
  const cover = options.cover
    ? await loadCover(options.cover)
    : options.media && options.media !== url
      ? await loadCover(options.media).catch(() => undefined)
      : undefined;
  const id = refIdFromString(url);
  const refPath = refYamlPath(lib, id);
  let duplicate = false;
  let ref: RefData;

  if (existsSync(refPath)) {
    duplicate = true;
    const { readRefFile } = await import("./yaml.ts");
    ref = readRefFile(refPath);
  } else {
    ref = {
      id,
      url,
      title,
      source: options.source,
      note: options.note,
      tags: options.tags,
      added: todayDate(),
    };
    if (!ref.source) delete ref.source;
    atomicWriteSync(refPath, stringifyRef(ref));
  }

  if (cover) ref = await setCover(lib, id, cover);
  await placeOnBoard(lib, id, options);
  return { id, duplicate, ref };
}

/** Saves a YouTube or Vimeo link with its title and a still. */
async function addEmbed(lib: string, embed: Embed, link: string, options: AddOptions): Promise<AddResult> {
  const { readRefFile } = await import("./yaml.ts");
  const id = refIdFromString(embed.url);
  const refPath = refYamlPath(lib, id);
  const duplicate = existsSync(refPath);
  if (!duplicate) {
    const info = await fetchEmbedInfo(embed, link);
    const still = await fetchEmbedStill(info);
    const poster = still ? `files/${id.slice(0, 2)}/${id}.poster.jpg` : undefined;
    if (still && poster) atomicWriteSync(join(lib, poster), still);
    const ref: RefData = {
      id,
      poster,
      url: embed.url,
      title: options.title ?? info.title ?? `${embed.provider === "youtube" ? "YouTube" : "Vimeo"} video`,
      source: options.source ?? embed.url,
      note: options.note,
      tags: options.tags,
      width: info.width,
      height: info.height,
      added: todayDate(),
    };
    atomicWriteSync(refPath, stringifyRef(ref));
  }
  await placeOnBoard(lib, id, options);
  return { id, duplicate, ref: readRefFile(refPath) };
}

/** Stores the video, GIF or animated WebP at `media`; undefined when it is none of those or cannot be had. */
async function addMoving(
  lib: string,
  media: string,
  page: string,
  options: AddOptions,
): Promise<AddResult | undefined> {
  if (!isHttpUrl(media)) return undefined;
  let buf: Buffer;
  let ext: string | null;
  try {
    const res = await fetch(media, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) return undefined;
    const ct = res.headers.get("content-type");
    ext = videoExtFromContentType(ct) ?? videoExtFromUrl(ct, media);
    if (ext) assertVideoSize(Number(res.headers.get("content-length")));
    else if (!/^image\/(gif|webp)\b/i.test(ct ?? "")) return undefined;
    buf = Buffer.from(await res.arrayBuffer());
    if (!ext) {
      ext = extFromBuffer(buf);
      if (!ext || !(await imageDimensions(buf, ext)).animated) return undefined;
    } else {
      assertVideoSize(buf.length);
    }
  } catch {
    return undefined;
  }
  const meta = { title: options.title ?? titleFromUrl(page), source: options.source ?? page };
  const result = await storeMedia(lib, buf, ext, meta, options);
  await placeOnBoard(lib, result.id, options);
  return result;
}

/** Direct video and GIF addresses a page offers for link previews. */
export function movingMediaInPage(html: string, base: string): string[] {
  const found: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const attr = (name: string) => {
      const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
      return m?.[1] ?? m?.[2] ?? m?.[3];
    };
    const key = (attr("property") ?? attr("name") ?? "").toLowerCase();
    const content = attr("content")?.replace(/&amp;/g, "&");
    if (!content) continue;
    const isVideo = /^(og:video(:url|:secure_url)?|twitter:player:stream)$/.test(key);
    const isGif = /^(og:image(:url|:secure_url)?|twitter:image)$/.test(key) && /\.gif(\?|$)/i.test(content);
    if (!isVideo && !isGif) continue;
    try {
      const abs = new URL(content, base).href;
      if (isVideo) found.unshift(abs);
      else found.push(abs);
    } catch {
      /* not an address */
    }
  }
  return [...new Set(found)].slice(0, 4);
}

/** Some servers send video as plain bytes; then the address says what it is. */
function videoExtFromUrl(ct: string | null, url: string): string | null {
  if (ct && !/^(application|binary)\/octet-stream\b/i.test(ct)) return null;
  const ext = extensionFromPath(new URL(url).pathname);
  return isVideoExtension(ext) ? ext : null;
}

function videoExtFromContentType(ct: string | null): string | null {
  if (!ct) return null;
  const map: Record<string, string> = {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/x-m4v": "m4v",
  };
  return map[ct.split(";")[0].trim().toLowerCase()] ?? null;
}

function looksLikeImage(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50) return true;
  if (buf[0] === 0x47 && buf[1] === 0x49) return true;
  if (buf.slice(0, 4).toString() === "RIFF") return true;
  const start = buf.slice(0, 200).toString("utf8");
  if (start.includes("<svg")) return true;
  return false;
}

function extFromContentType(ct: string | null): string | null {
  if (!ct) return null;
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/svg+xml": "svg",
  };
  return map[ct.split(";")[0].trim().toLowerCase()] ?? null;
}

function extFromBuffer(buf: Buffer): string | null {
  if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  if (buf[0] === 0x89 && buf[1] === 0x50) return "png";
  if (buf[0] === 0x47 && buf[1] === 0x49) return "gif";
  if (buf.slice(0, 4).toString() === "RIFF") return "webp";
  if (buf.slice(0, 100).toString("utf8").includes("<svg")) return "svg";
  return null;
}

export async function addInput(
  lib: string,
  input: string,
  options: AddOptions = {},
): Promise<AddResult> {
  const tagList = options.tags;
  if (typeof tagList === "string") {
    options = { ...options, tags: parseTagsCsv(tagList as string) };
  }
  if (isHttpUrl(input)) return addFromUrl(lib, input, options);
  return addFromFile(lib, input, options);
}
