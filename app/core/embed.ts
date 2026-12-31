import type { RefData } from "./types.ts";

// YouTube and Vimeo links. The video stays on their site and plays through
// their player; the library keeps the link, a still and the title.
// No Node imports here: the interface uses this file too.

export type Embed = {
  provider: "youtube" | "vimeo";
  videoId: string;
  /** Vimeo's key for unlisted videos. */
  hash?: string;
  /** Where to start, in seconds. */
  start?: number;
  /** One spelling per video and start time, so the same link is never saved twice. */
  url: string;
};

/** "310", "310s", "5m10s" or "1h2m3s", in seconds. */
function parseStart(raw: string | null | undefined): number | undefined {
  const m = raw?.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!m) return undefined;
  const total = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return total || undefined;
}

function youtube(videoId: string | undefined | null, start: number | undefined): Embed | undefined {
  if (!videoId || !/^[\w-]{11}$/.test(videoId)) return undefined;
  const url = `https://www.youtube.com/watch?v=${videoId}${start ? `&t=${start}s` : ""}`;
  return { provider: "youtube", videoId, start, url };
}

export function parseEmbed(link: string | undefined): Embed | undefined {
  let u: URL;
  try {
    u = new URL(link ?? "");
  } catch {
    return undefined;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);

  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const start = parseStart(u.searchParams.get("t") ?? u.searchParams.get("start"));
    if (host === "youtu.be") return youtube(parts[0], start);
    if (parts[0] === "watch") return youtube(u.searchParams.get("v"), start);
    if (["shorts", "embed", "live", "v"].includes(parts[0] ?? "")) return youtube(parts[1], start);
    return undefined;
  }

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    // /123, /123/hash, /channels/name/123, /groups/name/videos/123, player.vimeo.com/video/123?h=hash
    const m = u.pathname.match(/^\/(?:(?:channels\/[^/]+|groups\/[^/]+\/videos|video)\/)?(\d+)(?:\/([0-9a-f]+))?\/?$/);
    if (!m) return undefined;
    const hash = m[2] ?? u.searchParams.get("h")?.match(/^[0-9a-f]+$/)?.[0];
    const start = parseStart(u.hash.match(/^#t=(.+)$/)?.[1]);
    return {
      provider: "vimeo",
      videoId: m[1],
      hash,
      start,
      url: `https://vimeo.com/${m[1]}${hash ? `/${hash}` : ""}${start ? `#t=${start}s` : ""}`,
    };
  }
  return undefined;
}

/** The YouTube or Vimeo video behind a link ref, if that is what it is. */
export function embedOf(ref: RefData): Embed | undefined {
  return ref.file ? undefined : parseEmbed(ref.url);
}

/**
 * The player's address. "preview" is the silent loop shown on hover, with no
 * controls; "full" has the site's own controls and starts paused.
 */
export function playerUrl(embed: Embed, mode: "preview" | "full"): string {
  const preview = mode === "preview";
  const q = new URLSearchParams();
  if (embed.provider === "youtube") {
    q.set("playsinline", "1");
    q.set("rel", "0");
    if (embed.start) q.set("start", String(embed.start));
    if (preview) {
      for (const [k, v] of Object.entries({ autoplay: "1", mute: "1", controls: "0", disablekb: "1", loop: "1", enablejsapi: "1" })) q.set(k, v);
      // YouTube only loops a single video when it is also its own playlist.
      q.set("playlist", embed.videoId);
    }
    return `https://www.youtube-nocookie.com/embed/${embed.videoId}?${q}`;
  }
  q.set("dnt", "1");
  if (embed.hash) q.set("h", embed.hash);
  if (preview) for (const [k, v] of Object.entries({ autoplay: "1", muted: "1", controls: "0", loop: "1" })) q.set(k, v);
  return `https://player.vimeo.com/video/${embed.videoId}?${q}${embed.start ? `#t=${embed.start}s` : ""}`;
}
