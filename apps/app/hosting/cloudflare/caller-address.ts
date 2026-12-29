// Cloudflare replaces this header when the caller sent one.
export const callerAddress = (request: Request): string | undefined =>
  request.headers.get("cf-connecting-ip") ?? undefined;
