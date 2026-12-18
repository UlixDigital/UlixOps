import { NextResponse, type NextRequest } from "next/server";

// The IP allowlist protects Ulix Digital's team and is enforced by the API after sign-in (A199),
// so companies and the public pages are not blocked by Ulix's networks.
// Strict CSP with a fresh nonce per request. Next.js reads the nonce from the request header
//    and adds it to its own scripts, so no inline script runs without it.
export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const isDev = process.env.NODE_ENV === "development";

  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Dev mode injects styles inline for hot reload; production uses only nonce'd styles.
    `style-src 'self' ${isDev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  // Cloudflare Tunnel can forward Server Actions without a usable Origin (logged as `null`)
  // while x-forwarded-host is the public host. Next.js then rejects the action as CSRF.
  // Only synthesize Origin for our known public host — never for arbitrary forwarded hosts.
  // Only when the browser itself says the request is same-origin (`Sec-Fetch-Site`): a cross-site
  // form POST (login CSRF) arrives with `Origin: null` too and must stay refused (A225).
  const forwardedHost = requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim();
  const origin = requestHeaders.get("origin");
  if (
    forwardedHost === "ulixops.ulixdigital.com" &&
    requestHeaders.get("sec-fetch-site") === "same-origin" &&
    (!origin || origin === "null")
  ) {
    const proto = requestHeaders.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
    requestHeaders.set("origin", `${proto}://${forwardedHost}`);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  // Authenticated hub pages must never be cached at the edge (A125: stale 2-site Sites list).
  response.headers.set("Cache-Control", "private, no-store, no-cache, max-age=0, must-revalidate");
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  response.headers.set("Vary", "Cookie");

  // Long-lived random device id, so sign-ins from a new browser can alert admins.
  if (!request.cookies.has(DEVICE_COOKIE)) {
    response.cookies.set(DEVICE_COOKIE, randomId(), {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: 400 * 24 * 60 * 60,
    });
  }
  return response;
}

const DEVICE_COOKIE = "__Host-ulx_device";

/** 32 random bytes as base64url, the same format as every other UlixOps token. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
