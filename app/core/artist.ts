import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import sharp from "sharp";
import YAML from "yaml";
import { refIdFromString, trashDir } from "./paths.ts";
import type { ArtistData } from "./types.ts";
import { atomicWriteSync, isHttpUrl } from "./util.ts";

// The artist roster: people and studios to look at, one YAML file each under
// library/artists/, with a picture next to it when their page offers one.

const PAGE_TIMEOUT_MS = 10_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;

type Platform = {
  label: string;
  hosts: string[];
  /** A profile is the first path segment, and these first segments are not profiles. */
  notProfiles?: string[];
};

const PLATFORMS: Platform[] = [
  {
    label: "Instagram",
    hosts: ["instagram.com"],
    notProfiles: ["p", "reel", "reels", "tv", "explore", "stories", "accounts", "direct"],
  },
  {
    label: "Behance",
    hosts: ["behance.net"],
    notProfiles: ["gallery", "search", "galleries", "joblist", "assets", "live", "collection"],
  },
  {
    label: "Dribbble",
    hosts: ["dribbble.com"],
    notProfiles: ["shots", "search", "tags", "designers", "jobs", "stories", "signup", "session"],
  },
  { label: "YouTube", hosts: ["youtube.com"], notProfiles: ["watch", "shorts", "playlist", "results"] },
  { label: "Vimeo", hosts: ["vimeo.com"] },
  { label: "TikTok", hosts: ["tiktok.com"] },
  { label: "Pinterest", hosts: ["pinterest.com"], notProfiles: ["pin", "search"] },
  { label: "X", hosts: ["x.com", "twitter.com"] },
  { label: "LinkedIn", hosts: ["linkedin.com"] },
  { label: "Are.na", hosts: ["are.na"] },
  { label: "ArtStation", hosts: ["artstation.com"], notProfiles: ["artwork", "search"] },
];

// On these the profile is exactly one segment, so /name/tagged and /name?igsh=… are /name.
const ONE_SEGMENT = new Set(["Instagram", "Behance", "Dribbble"]);

export type ArtistLink = {
  id: string;
  url: string;
  platform: string;
  handle?: string;
};

function platformFor(host: string): Platform | undefined {
  return PLATFORMS.find((p) => p.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

/** Tidies a link and works out whose it is. Two spellings of one profile get one id. */
export function parseArtistLink(input: string): ArtistLink {
  let raw = input.trim();
  if (raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Not a link: ${input}`);
  }
  if (!isHttpUrl(raw) || !u.hostname.includes(".")) throw new Error(`Not a link: ${input}`);

  const host = u.hostname.replace(/^(www|m)\./, "");
  const platform = platformFor(host);
  const segments = u.pathname.split("/").filter(Boolean);
  u.hash = "";

  if (!platform) {
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|igsh$)/.test(key)) u.searchParams.delete(key);
    }
    const path = u.pathname.replace(/\/+$/, "");
    const url = `${u.protocol}//${u.host}${path || "/"}${u.search}`;
    return { id: refIdFromString(`artist:${host}${path}${u.search}`), url, platform: "Website" };
  }

  const first = segments[0]?.toLowerCase();
  if (!first || platform.notProfiles?.includes(first)) {
    throw new Error(`That ${platform.label} link is not a profile. Use the link to the artist's own page.`);
  }
  const kept = (ONE_SEGMENT.has(platform.label) ? segments.slice(0, 1) : segments).join("/");
  const handle = decodeURIComponent(kept.split("/").pop()!).replace(/^@/, "");
  return {
    id: refIdFromString(`artist:${platform.hosts[0]}/${kept.toLowerCase()}`),
    url: `https://${u.host}/${kept}`,
    platform: platform.label,
    handle,
  };
}

function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return named[body.toLowerCase()] ?? whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export type PageDetails = { title?: string; siteName?: string; description?: string; image?: string };

/** The title, description and picture a page offers for link previews. */
export function readPageDetails(html: string): PageDetails {
  const meta = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const attr = (name: string) => {
      const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
      return m ? (m[1] ?? m[2]) : undefined;
    };
    const key = (attr("property") ?? attr("name"))?.toLowerCase();
    const content = attr("content");
    if (key && content && !meta.has(key)) meta.set(key, decodeEntities(content).replace(/\s+/g, " ").trim());
  }
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return {
    title:
      meta.get("og:title") ||
      meta.get("twitter:title") ||
      (titleTag ? decodeEntities(titleTag).replace(/\s+/g, " ").trim() : undefined),
    siteName: meta.get("og:site_name"),
    description: meta.get("og:description") || meta.get("description"),
    image: meta.get("og:image") || meta.get("twitter:image"),
  };
}

/** The artist's name out of a page title, or undefined when the title is only the platform's own. */
export function nameFromTitle(title: string | undefined, platform: string): string | undefined {
  if (!title) return undefined;
  if (platform === "Website") return title;
  const name = title
    .replace(/\s*\(@[^)]*\).*$/, "")
    .replace(new RegExp(`\\s*(?:\\bon|[|•·:/–—-]+)\\s*${platform.replace(".", "\\.")}\\b.*$`, "i"), "")
    .trim();
  if (!name || name.toLowerCase() === platform.toLowerCase()) return undefined;
  if (/^(log ?in|sign (in|up)|page not found|just a moment|access denied)/i.test(name)) return undefined;
  return name;
}

async function readCapped(res: Response, max: number): Promise<Buffer | undefined> {
  if (Number(res.headers.get("content-length")) > max || !res.body) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function get(url: string): Promise<Response> {
  return fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; refs/0.1)", "accept-language": "en" },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
  });
}

// Many profiles sit behind a login or refuse automated visits. That is not an
// error: the artist is saved with what the link itself says.
async function fetchDetails(url: string): Promise<PageDetails> {
  try {
    const res = await get(url);
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "")) return {};
    const buf = await readCapped(res, MAX_PAGE_BYTES);
    if (!buf) return {};
    const details = readPageDetails(buf.toString("utf8"));
    if (details.image) details.image = new URL(details.image, res.url || url).href;
    return details;
  } catch {
    return {};
  }
}

async function savePicture(lib: string, id: string, url: string | undefined): Promise<string | undefined> {
  if (!url || !isHttpUrl(url)) return undefined;
  try {
    const res = await get(url);
    if (!res.ok) return undefined;
    const buf = await readCapped(res, MAX_PICTURE_BYTES);
    if (!buf) return undefined;
    const small = await sharp(buf)
      .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const rel = `artists/${id}.webp`;
    atomicWriteSync(join(lib, rel), small);
    return rel;
  } catch {
    return undefined;
  }
}

function artistPath(lib: string, id: string): string {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new Error(`Invalid artist id: ${id}`);
  return join(lib, "artists", `${id}.yaml`);
}

const KEY_ORDER = [
  "id",
  "name",
  "url",
  "platform",
  "handle",
  "description",
  "note",
  "tags",
  "image",
  "added",
] as const;

function writeArtist(lib: string, artist: ArtistData): void {
  const doc: Record<string, unknown> = {};
  for (const key of KEY_ORDER) {
    const val = artist[key];
    if (val === undefined || val === "" || (Array.isArray(val) && !val.length)) continue;
    doc[key] = val;
  }
  atomicWriteSync(artistPath(lib, artist.id), YAML.stringify(doc, { lineWidth: 0 }).trimEnd() + "\n");
}

export function getArtist(lib: string, id: string): ArtistData {
  const path = artistPath(lib, id);
  if (!existsSync(path)) throw new Error(`Artist not found: ${id}`);
  return YAML.parse(readFileSync(path, "utf8")) as ArtistData;
}

function listArtistIds(lib: string): string[] {
  const dir = join(lib, "artists");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^[a-f0-9]{12}\.yaml$/.test(f))
    .map((f) => f.slice(0, -".yaml".length));
}

export function countArtists(lib: string): number {
  return listArtistIds(lib).length;
}

/** Every artist, by name. */
export function listArtists(lib: string): ArtistData[] {
  return listArtistIds(lib)
    .map((id) => getArtist(lib, id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type ArtistInput = { name?: string; note?: string; tags?: string[] };

/** Adds an artist from a link. One already on the roster is returned as it is. */
export async function addArtist(
  lib: string,
  link: string,
  input: ArtistInput = {},
): Promise<{ artist: ArtistData; duplicate: boolean }> {
  const parsed = parseArtistLink(link);
  if (existsSync(artistPath(lib, parsed.id))) {
    return { artist: getArtist(lib, parsed.id), duplicate: true };
  }
  const page = await fetchDetails(parsed.url);
  const pageName = nameFromTitle(
    (parsed.platform === "Website" && page.siteName) || page.title,
    parsed.platform,
  );
  const artist: ArtistData = {
    id: parsed.id,
    name: input.name?.trim() || pageName || parsed.handle || new URL(parsed.url).hostname.replace(/^www\./, ""),
    url: parsed.url,
    platform: parsed.platform,
    handle: parsed.handle,
    // Without a name the page was a login wall, and its text is the platform's, not the artist's.
    description: pageName ? page.description?.slice(0, 400) : undefined,
    note: input.note?.trim() || undefined,
    tags: input.tags,
    image: pageName ? await savePicture(lib, parsed.id, page.image) : undefined,
    added: new Date().toISOString().slice(0, 10),
  };
  writeArtist(lib, artist);
  return { artist: getArtist(lib, parsed.id), duplicate: false };
}

export function updateArtist(lib: string, id: string, input: ArtistInput): ArtistData {
  const artist = getArtist(lib, id);
  if (input.name?.trim()) artist.name = input.name.trim();
  if (input.note !== undefined) artist.note = input.note.trim() || undefined;
  if (input.tags !== undefined) artist.tags = input.tags;
  writeArtist(lib, artist);
  return getArtist(lib, id);
}

/** Moves an artist and their picture to the trash folder. */
export async function deleteArtist(lib: string, id: string): Promise<void> {
  const artist = getArtist(lib, id);
  const trash = trashDir(lib);
  await mkdir(trash, { recursive: true });
  if (artist.image) {
    const abs = join(lib, artist.image);
    if (existsSync(abs)) renameSync(abs, join(trash, `artist-${basename(abs)}`));
  }
  renameSync(artistPath(lib, id), join(trash, `artist-${id}.yaml`));
}
