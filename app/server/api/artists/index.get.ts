import { listArtists } from "~~/core/artist.ts";
import { library } from "../../utils/lib.ts";

export default defineEventHandler(() => ({ artists: listArtists(library()) }));
