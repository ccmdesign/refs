import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { createBoard } from "../core/board.ts";
import { parseEmbed, playerUrl } from "../core/embed.ts";
import { addFromBuffer, addFromUrl, movingMediaInPage } from "../core/intake.ts";
import { deleteRef, getRef } from "../core/ref.ts";
import { stillImagePath } from "../core/video.ts";
import { stringifyRef } from "../core/yaml.ts";
import { cleanupLibrary, tempLibrary } from "./helpers.ts";

const ID = "aqz-KE-bpKQ";

/** Two 8×8 frames, red then blue. */
function animation(format: "gif" | "webp"): Promise<Buffer> {
  const raw = Buffer.concat([Buffer.alloc(192), Buffer.alloc(192)]);
  for (let i = 0; i < 64; i++) {
    raw[i * 3] = 255;
    raw[192 + i * 3 + 2] = 255;
  }
  const img = sharp(raw, { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } });
  return (format === "gif" ? img.gif() : img.webp()).toBuffer();
}

function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 480, height: 360, channels: 3, background: "red" } }).jpeg().toBuffer();
}

type Reply = { type: string; body: Buffer | string } | undefined;
function stubFetch(reply: (url: string) => Reply) {
  const mock = vi.fn(async (input: string) => {
    const r = reply(String(input));
    if (!r) return new Response("no", { status: 404 });
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), {
      headers: { "content-type": r.type },
    });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

describe("YouTube and Vimeo links", () => {
  it("reads every spelling of a YouTube link as one video", () => {
    const plain = `https://www.youtube.com/watch?v=${ID}`;
    for (const link of [
      plain,
      `https://youtu.be/${ID}?si=abc`,
      `https://m.youtube.com/watch?app=desktop&v=${ID}&list=PL1`,
      `https://www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/embed/${ID}`,
    ]) {
      expect(parseEmbed(link)?.url).toBe(plain);
    }
    expect(parseEmbed(`${plain}&t=1m5s`)).toMatchObject({ start: 65, url: `${plain}&t=65s` });
  });

  it("reads Vimeo links, unlisted ones included", () => {
    expect(parseEmbed("https://vimeo.com/76979871")).toMatchObject({ provider: "vimeo", videoId: "76979871" });
    expect(parseEmbed("https://vimeo.com/channels/staffpicks/76979871")?.url).toBe("https://vimeo.com/76979871");
    const unlisted = parseEmbed("https://player.vimeo.com/video/76979871?h=ab12cd")!;
    expect(unlisted.url).toBe("https://vimeo.com/76979871/ab12cd");
    expect(playerUrl(unlisted, "full")).toContain("h=ab12cd");
  });

  it("leaves pages that are not one video alone", () => {
    for (const link of ["https://www.youtube.com/@someone", "https://vimeo.com/someone", "https://notyoutube.com/watch?v=" + ID, "nope", undefined]) {
      expect(parseEmbed(link)).toBeUndefined();
    }
  });

  it("previews silently without controls, and opens with them", () => {
    const e = parseEmbed(`https://youtu.be/${ID}?t=30`)!;
    expect(playerUrl(e, "preview")).toMatch(/start=30.*autoplay=1&mute=1&controls=0/);
    expect(playerUrl(e, "full")).not.toMatch(/mute|controls|autoplay/);
  });
});

describe("moving refs from the web", () => {
  let lib: string;
  beforeEach(() => {
    lib = tempLibrary();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanupLibrary(lib);
  });

  it("saves a YouTube link with its title and a still in the video's shape", async () => {
    const still = await jpeg();
    stubFetch((u) =>
      u.includes("oembed")
        ? { type: "application/json", body: JSON.stringify({ title: "Big Buck Bunny", width: 200, height: 113 }) }
        : u.endsWith("hqdefault.jpg") ? { type: "image/jpeg", body: still } : undefined,
    );
    createBoard(lib, "motion");
    const { id, ref } = await addFromUrl(lib, `https://youtu.be/${ID}`, { board: "motion" });
    expect(ref).toMatchObject({ title: "Big Buck Bunny", width: 1280, height: 720, url: `https://www.youtube.com/watch?v=${ID}` });
    const meta = await sharp(join(lib, ref.poster!)).metadata();
    expect([meta.width, meta.height]).toEqual([1280, 720]);
    const out = YAML.parse(readFileSync(join(lib, "out", "motion", "refs.yaml"), "utf8")).refs[0];
    expect(out).toMatchObject({ type: "video", url: ref.url });
    expect(existsSync(join(lib, "out", "motion", out.poster))).toBe(true);
    expect((await addFromUrl(lib, `https://www.youtube.com/shorts/${ID}`)).duplicate).toBe(true);
    await deleteRef(lib, id);
    expect(existsSync(join(lib, ref.poster!))).toBe(false);
  });

  it("saves the link even when nothing can be fetched, and does not keep asking", async () => {
    const mock = stubFetch(() => undefined);
    const { id, ref } = await addFromUrl(lib, "https://vimeo.com/76979871");
    expect(ref).toMatchObject({ title: "Vimeo video" });
    expect(ref.poster).toBeUndefined();
    expect(await stillImagePath(lib, getRef(lib, id))).toBeUndefined();
    const calls = mock.mock.calls.length;
    expect(await stillImagePath(lib, getRef(lib, id))).toBeUndefined();
    expect(mock.mock.calls.length).toBe(calls);
  });

  it("fetches a still for a link saved before previews existed", async () => {
    const still = await jpeg();
    stubFetch((u) => (u.endsWith("maxresdefault.jpg") ? { type: "image/jpeg", body: still } : undefined));
    const id = "0123456789ab";
    await addFromBuffer(lib, still, "makes-dirs.jpg");
    writeFileSync(join(lib, "refs", `${id}.yaml`), stringifyRef({ id, url: `https://youtu.be/${ID}` }));
    expect(await stillImagePath(lib, getRef(lib, id))).toBeTruthy();
    expect(getRef(lib, id)).toMatchObject({ width: 1280, height: 720 });
  });

  it("keeps a page that blocks the app as a titled link, but reports a missing page or blocked picture", async () => {
    let status = 403;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status })));
    createBoard(lib, "motion");
    const link = "https://www.behance.net/gallery/244729179/The-Sunset-Maker";
    const { id, ref } = await addFromUrl(lib, link, { board: "motion" });
    expect(ref).toMatchObject({ url: link, title: "The Sunset Maker" });
    expect(ref.file).toBeUndefined();
    expect(readFileSync(join(lib, "boards", "motion.yaml"), "utf8")).toContain(id);
    expect((await addFromUrl(lib, link)).duplicate).toBe(true);
    await expect(addFromUrl(lib, "https://example.com/a.jpg")).rejects.toThrow("403");
    status = 404;
    await expect(addFromUrl(lib, "https://example.com/gone")).rejects.toThrow("404");
  });

  it("gives a link the picture it was dragged with as its cover", async () => {
    const picture = await jpeg();
    const project = "https://www.behance.net/gallery/257379373/Distance";
    vi.stubGlobal("fetch", vi.fn(async (u: string) =>
      u.endsWith(".jpg")
        ? new Response(new Uint8Array(picture), { headers: { "content-type": "image/jpeg" } })
        : new Response("no", { status: u.endsWith(".gone") ? 404 : 403 })));
    createBoard(lib, "motion");
    const pasted = await addFromUrl(lib, `${project}?tracking_source=x`, { board: "motion" });
    expect(pasted.ref).toMatchObject({ url: project, title: "Distance" });
    expect(await stillImagePath(lib, pasted.ref)).toBeUndefined();

    const dragged = await addFromUrl(lib, `${project}/modules/1503035023`, { media: "https://cdn.test/a.jpg" });
    expect(dragged).toMatchObject({ id: pasted.id, duplicate: true, ref: { width: 480, height: 360 } });
    expect(existsSync((await stillImagePath(lib, dragged.ref))!)).toBe(true);
    // Its board's folder gets the cover even though the drag was not onto that board.
    const out = YAML.parse(readFileSync(join(lib, "out", "motion", "refs.yaml"), "utf8")).refs[0];
    expect(out.type).toBeUndefined();
    expect(existsSync(join(lib, "out", "motion", out.poster))).toBe(true);

    const file = join(lib, "cover.png");
    await sharp({ create: { width: 50, height: 100, channels: 4, background: "blue" } }).png().toFile(file);
    expect((await addFromUrl(lib, project, { cover: file })).ref).toMatchObject({ width: 50, height: 100 });
    // A dragged picture that cannot be had leaves the card; a cover asked for by name must load.
    expect((await addFromUrl(lib, "https://www.behance.net/gallery/1/One", { media: "https://cdn.test/a.gone" })).ref.poster).toBeUndefined();
    await expect(addFromUrl(lib, "https://www.behance.net/gallery/2/Two", { cover: "https://cdn.test/a.gone" })).rejects.toThrow("404");
  });

  it("records whether a GIF moves", async () => {
    expect((await addFromBuffer(lib, await animation("gif"), "a.gif")).ref).toMatchObject({ animated: true, height: 8 });
    const still = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } }).gif().toBuffer();
    expect((await addFromBuffer(lib, still, "b.gif")).ref.animated).toBe(false);
  });

  it("takes the moving picture inside a dragged link, and keeps the page as its source", async () => {
    const webp = await animation("webp");
    stubFetch((u) => (u.includes("cdn") ? { type: "image/webp", body: webp } : { type: "text/html", body: "<p>" }));
    const { ref } = await addFromUrl(lib, "https://site.example/gifs/cat", { media: "https://cdn.example/1.webp" });
    expect(ref).toMatchObject({ animated: true, source: "https://site.example/gifs/cat", title: "cat" });
  });

  it("keeps a dragged link as a link when the picture inside it is still", async () => {
    const still = await jpeg();
    stubFetch((u) => (u.includes("cdn") ? { type: "image/jpeg", body: still } : { type: "text/html", body: "<p>" }));
    const { ref } = await addFromUrl(lib, "https://site.example/post", { media: "https://cdn.example/1.jpg" });
    expect(ref.file).toBeUndefined();
    expect(ref.url).toBe("https://site.example/post");
  });

  it("finds a page's own video, and falls back to the link when it is a player page", async () => {
    const page = `<meta content="/v.mp4?a=1&amp;b=2" property="og:video:url"><meta property=og:image content=https://x.example/a.gif>`;
    expect(movingMediaInPage(page, "https://x.example/p")).toEqual(["https://x.example/v.mp4?a=1&b=2", "https://x.example/a.gif"]);
    stubFetch((u) =>
      u.includes("v.mp4") && !u.includes("player") ? { type: "video/mp4", body: "pretend video" } : { type: "text/html", body: page },
    );
    expect((await addFromUrl(lib, "https://x.example/p")).ref).toMatchObject({ kind: "video", source: "https://x.example/p" });
    stubFetch(() => ({ type: "text/html", body: page }));
    expect((await addFromUrl(lib, "https://y.example/p")).ref.file).toBeUndefined();
  });
});
