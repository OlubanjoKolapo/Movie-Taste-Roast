import { roast } from "../src/lib/roast.js";
import { decodeSlug } from "../src/lib/slugcodec.js";
import type { Pick } from "../src/lib/types.js";
import { resolveTitles } from "./_titles.js";

export const config = { runtime: "edge" };

/**
 * Serves /r/{slug} (rewritten here by vercel.json). It is the normal app page, with the
 * preview tags filled in for this roast, because WhatsApp, X and iMessage read the HTML
 * without running any JavaScript.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const possessive = (name: string) => (name.endsWith("s") ? `${name}’` : `${name}’s`);

let shell: { html: string; at: number } | null = null;
async function appShell(origin: string): Promise<string> {
  if (shell && Date.now() - shell.at < 60_000) return shell.html;
  const res = await fetch(`${origin}/index.html`);
  if (!res.ok) throw new Error(`index.html ${res.status}`);
  shell = { html: await res.text(), at: Date.now() };
  return shell.html;
}

function setMeta(html: string, attr: "property" | "name", key: string, value: string) {
  const re = new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`);
  const tag = `<meta ${attr}="${key}" content="${esc(value)}" />`;
  return re.test(html) ? html.replace(re, tag) : html.replace("</head>", `    ${tag}\n  </head>`);
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const html = await appShell(url.origin);
  const page = (body: string, cache: string) =>
    new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });

  const data = decodeSlug(slug);
  if (!data) return page(html, "public, max-age=0, s-maxage=300");

  try {
    const titles = await resolveTitles(data.items.map((i) => i.key));
    const picks: Pick[] = data.items.filter((i) => titles.has(i.key)).map((i) => ({ title: titles.get(i.key)!, rating: i.rating }));
    if (picks.length < 3) return page(html, "public, max-age=0, s-maxage=300");
    const r = roast({ picks, heat: data.heat });

    const site = (process.env.VITE_SITE_URL || url.origin).replace(/\/$/, "");
    const who = data.name ? data.name : "Someone";
    const title = `${who} scored ${r.score}/100 on Movie Roast`;
    const description = `${data.name ? possessive(data.name) : "Their"} taste type: ${r.type}. Think yours is better? Get roasted.`;
    const image = `${site}/api/og?slug=${encodeURIComponent(slug)}`;

    let out = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(`${title} · movieroast.`)}</title>`);
    out = setMeta(out, "name", "description", description);
    for (const [k, v] of [
      ["og:title", title],
      ["og:description", description],
      ["og:image", image],
      ["og:image:type", "image/png"],
      ["og:url", `${site}/r/${slug}`],
    ])
      out = setMeta(out, "property", k, v);
    for (const [k, v] of [
      ["twitter:title", title],
      ["twitter:description", description],
      ["twitter:image", image],
    ])
      out = setMeta(out, "name", k, v);
    // The slug fully determines this page, so edge caches can keep it.
    return page(out, "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800");
  } catch (err) {
    console.error("share page error:", err instanceof Error ? err.message : err);
    return page(html, "public, max-age=0, s-maxage=60");
  }
}
