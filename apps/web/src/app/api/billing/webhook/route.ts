// Stripe webhook (A204). Only the web container is reachable from outside, so this passes
// Stripe's request to the API unchanged (exact body and signature header). The API checks the
// signature; nothing here trusts or reads the body.
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const API_URL = process.env.API_URL || "http://localhost:4000";
const MAX_BYTES = 1024 * 1024;

export async function POST(request: Request) {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "bad_signature" }, { status: 400 });
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BYTES)
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  try {
    const res = await fetch(new URL("/billing/webhook", API_URL), {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return NextResponse.json(await res.json().catch(() => ({})), { status: res.status });
  } catch {
    // Stripe retries on any non-2xx.
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
