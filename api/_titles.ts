import { BY_KEY } from "../src/data/catalogue.js";
import type { Title } from "../src/lib/types.js";
import { tmdbConfigured, tmdbFetch, toTitle } from "./_shared.js";

/** Catalogue first, then TMDb by id. Unknown ids are dropped. */
export async function resolveTitles(keys: string[]): Promise<Map<string, Title>> {
  const out = new Map<string, Title>();
  const missing: string[] = [];
  for (const k of keys) {
    const t = BY_KEY.get(k);
    if (t) out.set(k, t);
    else missing.push(k);
  }
  if (missing.length && tmdbConfigured()) {
    await Promise.all(
      missing.map(async (k) => {
        const type = k[0] === "m" ? "movie" : "tv";
        try {
          const res = await tmdbFetch(`/${type}/${k.slice(1)}`, { language: "en-US" });
          if (res.ok) out.set(k, toTitle(await res.json(), type) as Title);
        } catch {
          /* skip */
        }
      }),
    );
  }
  return out;
}
