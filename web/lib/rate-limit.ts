import { getCloudflareContext } from "@opennextjs/cloudflare";
import { headers } from "next/headers";

type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

// True when this visitor has used up the limit set in wrangler.jsonc. Cloudflare counts
// roughly and per location, so this slows abuse down; it is not an exact cap.
// Pages leave out `who`; routes pass the request's headers, or an id to count by that instead
// of by internet address, which everyone on one network shares.
export async function tooMany(
  name: "CHECKOUT_LIMITER" | "WELCOME_LIMITER" | "DEVICE_LIMITER" | "ANSWER_LIMITER",
  who?: Headers | string
): Promise<boolean> {
  let limiter: Limiter | undefined;
  try {
    limiter = (getCloudflareContext().env as unknown as Record<string, Limiter>)[name];
  } catch {
    // Not on Cloudflare: tests and next dev.
  }
  if (!limiter) return false;
  const key = typeof who === "string" ? who : ((who ?? (await headers())).get("cf-connecting-ip") ?? "unknown");
  return !(await limiter.limit({ key })).success;
}
