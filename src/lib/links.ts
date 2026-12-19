/* Links back into MovieTonight. UTM tags let MovieTonight measure what the roast sends over. */
const base = ((import.meta.env.VITE_MOVIETONIGHT_URL as string | undefined) || "https://movietonight.ai/").replace(/\/?$/, "/");

const utm = (content: string) =>
  `utm_source=movieroast&utm_medium=referral&utm_campaign=taste_roast&utm_content=${encodeURIComponent(content)}`;

export const MOVIETONIGHT_URL = `${base}?${utm("footer")}`;
/** "taste" carries the roast slug, so MovieTonight can attribute the sign-up and later import the picks. */
export const movieTonightFix = (typeLabel: string, slug?: string) =>
  `${base}?${utm(typeLabel.toLowerCase().replace(/[^a-z]+/g, "-"))}${slug ? `&taste=${encodeURIComponent(slug)}` : ""}`;
export const movieTonightProfile = (handle: string) => `${base}u/${encodeURIComponent(handle)}`;
