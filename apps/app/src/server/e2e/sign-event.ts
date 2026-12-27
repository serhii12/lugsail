const encoder = new TextEncoder();

// As Stripe signs what it sends: https://docs.stripe.com/webhooks#verify-manually. A sandbox adds a v0
// that proves nothing, and entries for debugging.
export const signEvent = async (secret: string, body: string, at = Date.now()): Promise<string> => {
  const time = Math.floor(at / 1_000);
  const algorithm = { name: "HMAC", hash: "SHA-256" };

  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), algorithm, false, [
    "sign",
  ]);

  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${time}.${body}`));

  const hex = Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return `t=${time},v1=${hex},v0=${"0".repeat(64)},secret=whsec_****,destination=we_1`;
};
