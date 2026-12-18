// Same-origin check for plain route handlers (not Server Actions, which Next.js checks itself).
// The session cookie is SameSite=Strict too; this is the second layer (A225).
const PUBLIC_HOSTS = new Set(["ulixops.ulixdigital.com"]);

export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = req.headers.get("x-forwarded-host");
  return host === new URL(req.url).host || host === forwarded || PUBLIC_HOSTS.has(host);
}
