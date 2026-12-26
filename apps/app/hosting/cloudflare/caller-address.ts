// Cloudflare sets this header on every request, and replaces one that the caller sent.
export const callerAddress = (request: Request): string | undefined =>
  request.headers.get("cf-connecting-ip") ?? undefined;
