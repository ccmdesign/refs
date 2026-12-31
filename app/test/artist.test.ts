import { existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addArtist,
  countArtists,
  deleteArtist,
  listArtists,
  nameFromTitle,
  parseArtistLink,
  readPageDetails,
  updateArtist,
} from "../core/artist.ts";
import { cleanupLibrary, tempLibrary } from "./helpers.ts";

describe("artist links", () => {
  it("gives one profile one id, however it is written", () => {
    const a = parseArtistLink("https://www.instagram.com/Some.Artist/?igsh=abc");
    const b = parseArtistLink("instagram.com/some.artist/tagged/");
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({ platform: "Instagram", handle: "Some.Artist", url: "https://www.instagram.com/Some.Artist" });
    expect(parseArtistLink("http://www.studio.example/?utm_source=x").id).toBe(
      parseArtistLink("https://studio.example").id,
    );
  });

  it("names the platform", () => {
    expect(parseArtistLink("https://www.behance.net/someone").platform).toBe("Behance");
    expect(parseArtistLink("https://dribbble.com/someone").platform).toBe("Dribbble");
    expect(parseArtistLink("https://www.youtube.com/@someone")).toMatchObject({ platform: "YouTube", handle: "someone" });
    expect(parseArtistLink("https://notinstagram.com/someone").platform).toBe("Website");
  });

  it("refuses a single post, a platform's home page and things that are not links", () => {
    for (const bad of [
      "https://www.instagram.com/p/abc123/",
      "https://www.behance.net/gallery/123/Project",
      "https://dribbble.com/shots/123-shot",
      "https://www.instagram.com/",
    ]) {
      expect(() => parseArtistLink(bad)).toThrow(/not a profile/);
    }
    for (const bad of ["", "just words", "javascript:alert(1)", "file:///etc/passwd", "localhost"]) {
      expect(() => parseArtistLink(bad)).toThrow(/Not a link/);
    }
  });
});

describe("page details", () => {
  it("reads link-preview tags in any attribute order", () => {
    const d = readPageDetails(
      `<title>Fallback</title><meta content="Ana &amp; Co &#x2022; Work" property="og:title"><meta name='description' content='Makes > things'>`,
    );
    expect(d.title).toBe("Ana & Co • Work");
    expect(d.description).toBe("Makes > things");
  });

  it("finds the name in platform titles and ignores login pages", () => {
    expect(nameFromTitle("Ana Silva (@ana) • Instagram photos and videos", "Instagram")).toBe("Ana Silva");
    expect(nameFromTitle("Ana Silva on Behance", "Behance")).toBe("Ana Silva");
    expect(nameFromTitle("Ana Silva | Dribbble", "Dribbble")).toBe("Ana Silva");
    expect(nameFromTitle("Instagram", "Instagram")).toBeUndefined();
    expect(nameFromTitle("Login • Instagram", "Instagram")).toBeUndefined();
  });
});

describe("artist roster", () => {
  let lib: string;
  beforeEach(() => {
    lib = tempLibrary();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanupLibrary(lib);
  });

  it("saves name and picture from the page, and reports a second add as a duplicate", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer();
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/me.png")
        ? new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } })
        : new Response(`<meta property="og:title" content="Ana Silva"><meta property="og:image" content="/me.png">`, {
            headers: { "content-type": "text/html" },
          }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { artist, duplicate } = await addArtist(lib, "https://ana.example", { note: "Type", tags: ["type"] });
    expect(duplicate).toBe(false);
    expect(artist).toMatchObject({ name: "Ana Silva", platform: "Website", note: "Type", tags: ["type"] });
    expect(existsSync(join(lib, artist.image!))).toBe(true);
    const calls = fetchMock.mock.calls.length;
    const again = await addArtist(lib, "ana.example/", { name: "Other" });
    expect(again).toMatchObject({ duplicate: true, artist: { name: "Ana Silva" } });
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("still saves an artist whose page cannot be read, then edits and trashes them", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { artist } = await addArtist(lib, "https://www.instagram.com/ana.silva/");
    expect(artist.name).toBe("ana.silva");
    updateArtist(lib, artist.id, { name: "Ana", note: "Colour", tags: ["a"] });
    expect(listArtists(lib)[0]).toMatchObject({ name: "Ana", note: "Colour", tags: ["a"] });
    updateArtist(lib, artist.id, { name: " ", note: "" });
    expect(listArtists(lib)[0]).toMatchObject({ name: "Ana" });
    expect(listArtists(lib)[0].note).toBeUndefined();
    await deleteArtist(lib, artist.id);
    expect(countArtists(lib)).toBe(0);
    expect(existsSync(join(lib, ".trash", `artist-${artist.id}.yaml`))).toBe(true);
  });
});
