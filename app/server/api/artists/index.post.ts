import { addArtist } from "~~/core/artist.ts";
import { library } from "../../utils/lib.ts";
import { parseTags } from "../../utils/tags.ts";

export default defineEventHandler(async (event) => {
  const body = await readBody<{ url?: string; name?: string; note?: string; tags?: string[] | string }>(event);
  if (!body?.url || typeof body.url !== "string") {
    throw createError({ statusCode: 400, statusMessage: "url is required" });
  }
  try {
    return await addArtist(library(), body.url, {
      name: body.name,
      note: body.note,
      tags: parseTags(body.tags),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not add artist";
    throw createError({ statusCode: 400, statusMessage: msg });
  }
});
