import { deleteArtist } from "~~/core/artist.ts";
import { library } from "../../utils/lib.ts";
import { assertRefId } from "../../utils/validate.ts";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") ?? "";
  assertRefId(id);
  try {
    await deleteArtist(library(), id);
    return { deleted: id };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not delete artist";
    throw createError({ statusCode: 404, statusMessage: msg });
  }
});
