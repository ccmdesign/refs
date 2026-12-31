import sharp from "sharp";
import type { Embed } from "./embed.ts";

// What YouTube and Vimeo say about a video, from their public oEmbed endpoints.
// Everything here is best effort: a private or offline video is still saved.

const TIMEOUT_MS = 10_000;
const MAX_WIDTH = 1280;

export type EmbedInfo = { title?: string; width?: number; height?: number; thumbnails: string[] };

async function get(url: string): Promise<Response | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? res : undefined;
  } catch {
    return undefined;
  }
}

/** `link` is the address as given: a Shorts link is how YouTube knows to report a tall video. */
export async function fetchEmbedInfo(embed: Embed, link: string = embed.url): Promise<EmbedInfo> {
  const endpoint =
    embed.provider === "youtube"
      ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link)}`
      : `https://vimeo.com/api/oembed.json?width=${MAX_WIDTH}&url=${encodeURIComponent(embed.url)}`;
  let data: { title?: string; width?: number; height?: number; thumbnail_url?: string } = {};
  try {
    data = (await (await get(endpoint))?.json()) ?? {};
  } catch {
    /* not JSON: go on without it */
  }
  const thumbnails: string[] = [];
  if (embed.provider === "youtube") {
    // The large still does not exist for every video.
    thumbnails.push(
      `https://i.ytimg.com/vi/${embed.videoId}/maxresdefault.jpg`,
      `https://i.ytimg.com/vi/${embed.videoId}/hqdefault.jpg`,
    );
  } else if (data.thumbnail_url) {
    thumbnails.push(data.thumbnail_url);
  }
  // YouTube reports a small rounded size; only the proportions are true.
  const w = Number(data.width);
  const h = Number(data.height);
  const ratio = w > 0 && h > 0 ? (embed.provider === "youtube" ? (w > h ? 16 / 9 : 9 / 16) : w / h) : 16 / 9;
  const width = ratio >= 1 ? MAX_WIDTH : Math.round(MAX_WIDTH * ratio);
  return { title: data.title || undefined, width, height: Math.round(width / ratio), thumbnails };
}

/** The first still that loads, cropped to the video's own shape (YouTube pads stills with bars). */
export async function fetchEmbedStill(info: EmbedInfo): Promise<Buffer | undefined> {
  for (const url of info.thumbnails) {
    const res = await get(url);
    if (!res) continue;
    try {
      return await sharp(Buffer.from(await res.arrayBuffer()))
        .resize({ width: info.width, height: info.height, fit: "cover" })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch {
      /* not an image: try the next */
    }
  }
  return undefined;
}
