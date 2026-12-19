// Share-link encoding lives in slugcodec.ts so server functions can use it without Vite.
export * from "./slugcodec";

/** Public site address used on share cards and links. */
export const SITE_URL = (import.meta.env.VITE_SITE_URL as string | undefined)?.replace(/\/$/, "") || "https://movie-roast.movietonight.ai";
export const SITE_HOST = SITE_URL.replace(/^https?:\/\//, "");
/** Links we hand out: the configured site in production, the current origin while developing. */
export const shareBase = () => (import.meta.env.PROD ? SITE_URL : window.location.origin);
export const roastUrl = (slug: string) => `${shareBase()}/r/${slug}`;
