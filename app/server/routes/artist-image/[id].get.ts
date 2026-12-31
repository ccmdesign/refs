import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { library } from "../../utils/lib.ts";
import { assertRefId } from "../../utils/validate.ts";

export default defineEventHandler((event) => {
  const id = getRouterParam(event, "id") ?? "";
  assertRefId(id);
  const abs = join(library(), "artists", `${id}.webp`);
  if (!existsSync(abs)) throw createError({ statusCode: 404, statusMessage: "No picture" });
  setHeader(event, "content-type", "image/webp");
  return sendStream(event, createReadStream(abs));
});
