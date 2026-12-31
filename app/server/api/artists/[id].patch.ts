import { updateArtist } from "~~/core/artist.ts";
import { library } from "../../utils/lib.ts";
import { parseTags } from "../../utils/tags.ts";
import { assertRefId } from "../../utils/validate.ts";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") ?? "";
  assertRefId(id);
  const body = await readBody<{ name?: string; note?: string; tags?: string[] | string }>(event);
  try {
    const artist = updateArtist(library(), id, {
      name: body?.name,
      note: body?.note,
      tags: parseTags(body?.tags),
    });
    return { artist };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not update artist";
    throw createError({ statusCode: 400, statusMessage: msg });
  }
});
