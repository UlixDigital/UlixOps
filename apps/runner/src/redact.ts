const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/**
 * Shapes of secrets that are recognisable without knowing the value (A230): the runner prints
 * WP-CLI, database and HTTP error text from other people's servers, and that text can carry a
 * password in a connection URL, an Authorization header or a `password=` setting.
 */
const SECRET_SHAPES: readonly [RegExp, string][] = [
  // user:password@host in any URL (database, FTP, HTTP)
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi, "$1[redacted]@"],
  // Authorization / Bearer / Basic values
  [/\b(authorization\s*[:=]\s*)(?:bearer|basic|token)?\s*[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]"],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]"],
  // password=..., secret: ..., token=..., api_key=... (also in JSON and PHP defines)
  [
    /\b((?:db_?)?(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)["']?\s*[:=,]\s*["']?)[^\s"',;)]{4,}/gi,
    "$1[redacted]",
  ],
  // Stripe, Google, Cloudflare/GitHub-style tokens, JWTs, AWS access keys
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, "[redacted stripe key]"],
  [/\bwhsec_[A-Za-z0-9]{8,}/g, "[redacted webhook secret]"],
  [/\bya29\.[A-Za-z0-9._-]{20,}/g, "[redacted google token]"],
  [/\b1\/\/[A-Za-z0-9._-]{30,}/g, "[redacted google refresh token]"],
  [/\bGOCSPX-[A-Za-z0-9_-]{10,}/g, "[redacted google client secret]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, "[redacted token]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted jwt]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted aws key]"],
];

/**
 * Makes text safe to leave the runner (job results, logs): removes private key blocks, anything shaped like a
 * credential, and any known secret (and each of its lines), then caps the length.
 */
export function redact(text: string, secrets: readonly string[] = [], maxLength = 2000): string {
  let out = text.replace(PEM_BLOCK, "[redacted private key]");
  for (const [pattern, replacement] of SECRET_SHAPES) out = out.replace(pattern, replacement);
  for (const secret of secrets) {
    if (!secret) continue;
    const pieces = [
      secret,
      ...secret
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length >= 16),
    ];
    for (const piece of pieces) out = out.split(piece).join("[redacted]");
  }
  return out.length > maxLength ? `${out.slice(0, maxLength)}… (truncated)` : out;
}
