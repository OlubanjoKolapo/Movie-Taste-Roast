import { ImageResponse } from "@vercel/og";
import { roast } from "../src/lib/roast.js";
import { decodeSlug } from "../src/lib/slugcodec.js";
import type { Pick } from "../src/lib/types.js";
import { resolveTitles } from "./_titles.js";

/**
 * GET /api/og?slug=…  →  the link-preview image for one roast (WhatsApp, X, iMessage, Slack).
 * Shows only what is deterministic for a slug (name, score, taste type, posters), so the preview
 * always matches the card the person shared. Cached for a year: a slug's image never changes.
 */

// 800×420 keeps the PNG under WhatsApp’s ~300 KB preview limit and is still sharp where previews show.
const W = 800;
const H = 420;
const S = W / 1200;
const px = (n: number) => Math.round(n * S);
const AMBER = "#fcbb00";

type Node = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Record<string, unknown>, ...children: (Node | string | null | false)[]): Node => ({
  type,
  props: { style: { display: "flex", ...style }, children: children.filter(Boolean) },
});

let fonts: Promise<{ name: string; data: ArrayBuffer; weight: 500 | 800 | 900; style: "normal" }[]> | null = null;
function loadFonts(origin: string) {
  fonts ??= Promise.all(
    ([500, 800, 900] as const).map(async (weight) => ({
      name: "Inter",
      weight,
      style: "normal" as const,
      data: await fetch(`${origin}/fonts/inter-${weight}.woff`).then((r) => {
        if (!r.ok) throw new Error(`font ${weight} ${r.status}`);
        return r.arrayBuffer();
      }),
    })),
  ).catch((e) => {
    fonts = null;
    throw e;
  });
  return fonts;
}

const possessive = (name: string) => (name.endsWith("s") ? `${name}’` : `${name}’s`);

function card(picks: Pick[], score: number, type: string, heat: string, name: string | undefined, host: string): Node {
  const posters = picks.filter((p) => p.title.poster).slice(0, 5);
  const savage = heat === "savage";
  // A fanned hand of posters on the right, like cards being laid down.
  const fan: Node[] = posters.map((p, i) => {
    const offset = i - (posters.length - 1) / 2;
    return {
      type: "img",
      props: {
        src: p.title.poster.replace(/\/t\/p\/w\d+\//, "/t/p/w185/"),
        width: px(176),
        height: px(264),
        style: {
          position: "absolute",
          left: px(172 + offset * 84),
          top: px(168 + Math.abs(offset) * 14),
          width: px(176),
          height: px(264),
          borderRadius: px(10),
          objectFit: "cover",
          transform: `rotate(${offset * 6}deg)`,
          boxShadow: `0 ${px(24)}px ${px(60)}px rgba(0,0,0,0.7)`,
          border: "1px solid rgba(255,255,255,0.12)",
        },
      },
    };
  });

  return h(
    "div",
    {
      width: W,
      height: H,
      backgroundColor: "#070708",
      backgroundImage: "radial-gradient(circle at 0% 0%, rgba(252,187,0,0.22), transparent 55%)",
      fontFamily: "Inter",
      color: "#fff",
      position: "relative",
    },
    h(
      "div",
      { flexDirection: "column", padding: `${px(54)}px 0 ${px(50)}px ${px(64)}px`, width: px(640), height: H, boxSizing: "border-box", justifyContent: "space-between" },
      h(
        "div",
        { alignItems: "center", gap: px(18) },
        h("div", { fontSize: px(34), fontWeight: 800, letterSpacing: px(-0.5) }, "movieroast", h("span", { color: AMBER }, ".")),
        h(
          "div",
          { fontSize: px(15), fontWeight: 800, letterSpacing: px(2.5), color: AMBER, border: `1.5px solid rgba(252,187,0,0.6)`, borderRadius: px(99), padding: `${px(6)}px ${px(14)}px` },
          "TASTE ROAST",
        ),
      ),
      h(
        "div",
        { flexDirection: "column" },
        h("div", { fontSize: px(22), fontWeight: 800, letterSpacing: px(4), color: AMBER }, `${name ? possessive(name).toUpperCase() : "THEIR"} TASTE · ${heat.toUpperCase()}`),
        h(
          "div",
          { alignItems: "flex-end", marginTop: px(4) },
          h(
            "div",
            { fontSize: px(200), fontWeight: 900, letterSpacing: px(-10), lineHeight: 1, color: savage ? "#fb923c" : "#fff" },
            String(score),
          ),
          h("div", { fontSize: px(46), fontWeight: 800, color: "#52525b", marginLeft: px(10), marginBottom: px(30) }, "/100"),
        ),
        h("div", { fontSize: px(46), fontWeight: 800, letterSpacing: px(-1), lineHeight: 1.1, maxWidth: px(560) }, type),
      ),
      h(
        "div",
        { flexDirection: "column", gap: px(6) },
        h("div", { fontSize: px(24), fontWeight: 500, color: "#a1a1aa" }, "Think your taste is better? Get roasted."),
        h("div", { fontSize: px(24), fontWeight: 800, color: AMBER }, host),
      ),
    ),
    h("div", { position: "relative", width: px(560), height: H }, ...fan),
  );
}

// Node runtime (the image library is too big for the edge limit). Imports need ".js" for Node ESM.
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const fallback = Response.redirect(new URL("/og.jpg", url.origin).toString(), 302);
  const data = decodeSlug(url.searchParams.get("slug") ?? "");
  if (!data) return fallback;
  try {
    const titles = await resolveTitles(data.items.map((i) => i.key));
    const picks: Pick[] = data.items.filter((i) => titles.has(i.key)).map((i) => ({ title: titles.get(i.key)!, rating: i.rating }));
    if (picks.length < 3) return fallback;
    const r = roast({ picks, heat: data.heat });
    const host = (process.env.VITE_SITE_URL || url.origin).replace(/^https?:\/\//, "").replace(/\/$/, "");
    return new ImageResponse(card(picks, r.score, r.type, data.heat, data.name, host) as never, {
      width: W,
      height: H,
      fonts: await loadFonts(url.origin),
      headers: { "cache-control": "public, max-age=86400, s-maxage=31536000, immutable" },
    });
  } catch (err) {
    console.error("og image error:", err instanceof Error ? err.message : err);
    return fallback;
  }
}
