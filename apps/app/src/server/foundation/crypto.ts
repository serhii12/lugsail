// foundation: random tokens and hashing on Web Crypto. Runs the same in Workers and Node.
const TOKEN_BYTES = 32;

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

// 256 bits from the platform CSPRNG, base64url (43 characters). Also a valid PKCE verifier.
export const randomToken = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));

const sha256 = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

export const sha256Hex = async (value: string): Promise<string> =>
  [...(await sha256(value))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

// The PKCE S256 transform (RFC 7636).
export const sha256Base64Url = async (value: string): Promise<string> =>
  toBase64Url(await sha256(value));

const hexOf = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export const hmacSha256Hex = async (secret: string, message: Uint8Array): Promise<string> => {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const bytes = new TextEncoder().encode(secret);
  const key = await crypto.subtle.importKey("raw", bytes, algorithm, false, ["sign"]);

  return hexOf(await crypto.subtle.sign("HMAC", key, new Uint8Array(message)));
};
