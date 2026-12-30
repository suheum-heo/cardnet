// UUIDv7, 48-bit Unix millisecond prefix and 74 random bits.
// Generate once at the start of a logical request, reuse for retries.
export function orderedKey(now = Date.now()) {
  const t = now.toString(16).padStart(12, "0");
  const uuid = crypto.randomUUID();
  return t.slice(0, 8) + "-" + t.slice(8) + "-7" + uuid.slice(15);
}
