import { BY_KEY } from "../src/data/catalogue";
import { roast } from "../src/lib/roast";
import type { Pick, Title } from "../src/lib/types";
import { json, rateLimited, tmdbConfigured, tmdbFetch, toTitle } from "./_shared";

export const config = { runtime: "edge" };

/** Accept calls only from this deployment, the configured public site, or local dev. */
function sameSite(req: Request): boolean {
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const allowed = new Set([new URL(req.url).host, req.headers.get("host") ?? ""]);
  for (const v of [process.env.VITE_SITE_URL, process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (!v) continue;
    try {
      allowed.add(new URL(v.startsWith("http") ? v : `https://${v}`).host);
    } catch {
      /* ignore bad values */
    }
  }
  return allowed.has(host) || /^localhost(:\d+)?$/.test(host);
}

/** Catalogue first, then TMDb by id. Unknown ids are dropped. */
async function resolveTitles(keys: string[]): Promise<Map<string, Title>> {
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

/**
 * POST /api/roast
 * Writes the roast copy (verdict, lines, compliment) with a language model.
 * The client already has the deterministic engine roast and falls back to it on any non-200,
 * so this endpoint can fail, time out or be switched off without breaking anything.
 *
 * Env:
 *   AI_PROVIDER     "gemini" (default) or "xai"
 *   GEMINI_API_KEY  GEMINI_MODEL (default gemini-3.5-flash-lite, falls back to 3.1)
 *   XAI_API_KEY     XAI_MODEL    (default grok-4-fast-non-reasoning)
 */

interface InPick {
  key: string;
  title: string;
  year: number;
  kind: string;
  genres: string[];
  lang: string;
  rating?: number;
}
interface Body {
  heat: "mild" | "medium" | "savage";
  picks: InPick[];
  engine: { score: number; type: string; typeLine: string };
}
interface Copy {
  verdict: string;
  lines: { text: string; keys: string[] }[];
  compliment: string;
}

const SYSTEM = `You are the Concierge at Movie Roast, a dry, sharp, warm film friend after one drink.
You roast a person's movie and TV taste based on the titles they picked. Rules:
- Roast the taste, never the person. Never mention or imply looks, body, age as an insult, identity, race, gender, religion, sexuality, disability, intelligence, money or mental health.
- Every line must name at least one of their titles, a countable pattern ("three Nolan films"), or a rating they gave ("you gave X a 9/10").
- Be specific and true to the actual films: reference well-known scenes, quotes, fandom habits or reputations.
- Short sentences. Second person. Dry wit over loud jokes. British-neutral spelling.
- No emoji, no hashtags, no em dashes, no exclamation marks, no swearing.
- Use curly apostrophes and quotes (’ “ ”). Ratings are written as 9/10.
- The verdict is a headline of 3 to 8 words, sentence case, ending with a full stop.
- The compliment starts with "But honestly: " and says something kind and true about one specific pick.
Heat: mild = gentle teasing; medium = honest and funny; savage = merciless about the taste, still kind to the human.
Return JSON only.`;

const COUNT = { mild: 3, medium: 4, savage: 5 } as const;

/* ---------- sanitising ---------- */

// Checked after title names are removed, so films like Poor Things or Suicide Squad don't trip it.
const BANNED =
  /\b(fat|ugly|stupid|idiot|dumb|moron|retard\w*|gay|lesbian|transgender|black people|white people|asians?|jews?|jewish|muslims?|religio\w*|autis\w*|kill yourself|kys|incel|loser|bald|neckbeard|no friends|single forever|unemployed)\b/i;
const unsafe = (text: string, titles: string[]) =>
  BANNED.test(titles.reduce((t, name) => t.split(name).join(" "), text));

function tidy(s: string, max: number): string {
  return s
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s*(?:[—–]|--)\s*/g, ", ")
    .replace(/\.\.\./g, "…")
    .replace(/!/g, ".")
    .replace(/(\w)'(\w)/g, "$1’$2")
    .replace(/(^|[\s(])"/g, "$1“")
    .replace(/"/g, "”")
    .replace(/(^|[\s(])'/g, "$1‘")
    .replace(/'/g, "’")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, max);
}

function clean(raw: Copy, body: Body): Copy | null {
  const valid = new Set(body.picks.map((p) => p.key));
  const titles = body.picks.map((p) => p.title);
  const names = titles.map((t) => t.toLowerCase());
  const lines = (raw.lines ?? [])
    .map((l) => ({ text: tidy(String(l.text ?? ""), 200), keys: (l.keys ?? []).filter((k) => valid.has(k)).slice(0, 3) }))
    .filter((l) => l.text.length > 12 && !unsafe(l.text, titles))
    // A line must point at something real: a key we know, or a title named in the text.
    .filter((l) => l.keys.length || names.some((n) => l.text.toLowerCase().includes(n.slice(0, 18))))
    .slice(0, COUNT[body.heat]);
  const verdict = tidy(String(raw.verdict ?? ""), 70);
  let compliment = tidy(String(raw.compliment ?? ""), 220);
  if (compliment && !compliment.startsWith("But honestly")) compliment = `But honestly: ${compliment}`;
  if (lines.length < 3 || !verdict || !compliment || unsafe(verdict, titles) || unsafe(compliment, titles)) return null;
  return { verdict, lines, compliment };
}

/* ---------- providers ---------- */

const SCHEMA = {
  type: "OBJECT",
  properties: {
    verdict: { type: "STRING" },
    lines: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { text: { type: "STRING" }, keys: { type: "ARRAY", items: { type: "STRING" } } },
        required: ["text", "keys"],
      },
    },
    compliment: { type: "STRING" },
  },
  required: ["verdict", "lines", "compliment"],
};

// Google retires model ids over time. If one returns 404, the next is tried.
const GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"].filter(Boolean))] as string[];

async function geminiCall(model: string, prompt: string, signal: AbortSignal, minimalThinking: boolean) {
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 1,
        // Headroom in case the model spends some tokens thinking before the JSON.
        maxOutputTokens: 1500,
        responseMimeType: "application/json",
        responseSchema: SCHEMA,
        // Roasts don't need reasoning; thinking only adds cost and delay.
        ...(minimalThinking ? { thinkingConfig: { thinkingLevel: "minimal" } } : {}),
      },
    }),
  });
}

async function gemini(prompt: string, signal: AbortSignal): Promise<string> {
  let last = "";
  for (const model of GEMINI_MODELS) {
    let res = await geminiCall(model, prompt, signal, true);
    // Older models reject thinkingConfig; retry once without it.
    if (res.status === 400) res = await geminiCall(model, prompt, signal, false);
    // Missing model, overloaded model or used-up free quota: try the next model,
    // which has its own capacity and its own free-tier limits.
    if ([404, 429, 500, 503].includes(res.status)) {
      last = `gemini ${res.status}: ${model}`;
      continue;
    }
    if (!res.ok) throw new Error(`gemini ${res.status}: ${model} ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    return data.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
  }
  throw new Error(last || "gemini: no model available");
}

async function xai(prompt: string, signal: AbortSignal): Promise<string> {
  const res = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.XAI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.XAI_MODEL || "grok-4-fast-non-reasoning",
      temperature: 1,
      max_tokens: 700,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: `${SYSTEM}\nJSON shape: {"verdict": string, "lines": [{"text": string, "keys": string[]}], "compliment": string}` },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`xai ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

/* ---------- handler ---------- */

const memo = new Map<string, Copy>();

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  // Only our own pages may call this. Scripts can fake Origin, but other websites' visitors can't.
  if (!sameSite(req)) return json({ error: "Forbidden" }, 403);
  const provider = process.env.AI_PROVIDER === "xai" ? "xai" : "gemini";
  const key = provider === "xai" ? process.env.XAI_API_KEY : process.env.GEMINI_API_KEY;
  if (!key) return json({ error: "AI is not configured" }, 503);
  if (rateLimited(req, 8)) return json({ error: "Slow down" }, 429);

  let raw: { heat?: unknown; picks?: unknown };
  try {
    const text = await req.text();
    if (text.length > 16_000) return json({ error: "Too large" }, 413);
    raw = JSON.parse(text);
  } catch {
    return json({ error: "Bad JSON" }, 400);
  }
  const heat = raw?.heat;
  if (heat !== "mild" && heat !== "medium" && heat !== "savage") return json({ error: "Bad input" }, 400);
  if (!Array.isArray(raw.picks)) return json({ error: "Bad input" }, 400);

  // Never trust titles from the browser: they would go straight into the prompt.
  // Look every pick up by its id and keep only the visitor's rating.
  const wanted = (raw.picks as { key?: unknown; rating?: unknown }[])
    .slice(0, 12)
    .filter((p) => typeof p?.key === "string" && /^[mt]\d{1,9}$/.test(p.key))
    .map((p) => ({
      key: p.key as string,
      rating: typeof p.rating === "number" && Number.isFinite(p.rating) ? Math.min(10, Math.max(1, Math.round(p.rating))) : undefined,
    }));
  const resolved = await resolveTitles(wanted.map((p) => p.key));
  const picks: Pick[] = wanted.filter((p) => resolved.has(p.key)).map((p) => ({ title: resolved.get(p.key)!, rating: p.rating }));
  if (picks.length < 3) return json({ error: "Need at least three known picks" }, 400);

  const engine = roast({ picks, heat });
  const body: Body = {
    heat,
    engine: { score: engine.score, type: engine.type, typeLine: engine.typeLine },
    picks: picks.map(({ title: t, rating }) => ({
      key: t.key,
      title: t.title,
      year: t.year,
      kind: t.kind,
      genres: t.genres,
      lang: t.lang,
      rating,
    })),
  };

  const memoKey = `${body.heat}:${body.picks.map((p) => p.key + (p.rating ?? "")).join(",")}`;
  const hit = memo.get(memoKey);
  if (hit) return json(hit);

  const prompt = `Heat: ${body.heat}. Write exactly ${COUNT[body.heat]} roast lines.
Their taste type (already decided): ${body.engine.type}. ${body.engine.typeLine}
Their taste score (already decided): ${body.engine.score}/100. Match the verdict's tone to it: high scores get grudging respect.
Their picks (key, title, year, kind, genres, language, their rating):
${body.picks.map((p) => `- ${p.key} | ${p.title} | ${p.year} | ${p.kind} | ${p.genres.join(", ")} | ${p.lang}${p.rating ? ` | ${p.rating}/10` : ""}`).join("\n")}
Each line: 1 to 3 short sentences, under 200 characters, and "keys" lists the key(s) of the titles it is about (empty only for a pure pattern line).
Use at least one pattern line across several titles. If ratings are given, one line should call out a rating choice.`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const text = await (provider === "xai" ? xai(prompt, ctrl.signal) : gemini(prompt, ctrl.signal));
    const parsed = JSON.parse(text.replace(/^```(?:json)?|```$/g, "").trim()) as Copy;
    const copy = clean(parsed, body);
    if (!copy) return json({ error: "Unusable output" }, 502);
    if (memo.size > 500) memo.clear();
    memo.set(memoKey, copy);
    return json(copy);
  } catch (err) {
    // Shows up in Vercel → Logs. The client only gets the provider's status code, never the key or body.
    const detail = err instanceof Error ? err.message : "unknown";
    console.error("roast model error:", detail);
    return json({ error: "Model unavailable", detail: detail.split(":")[0].slice(0, 40) }, 502);
  } finally {
    clearTimeout(timer);
  }
}
