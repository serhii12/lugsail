export const SESSION = "__Host-lugsail_session";

// Each sign-in has its own cookie, with its state after this name.
export const LOGIN = "__Host-lugsail_login";

// A minimal cookie jar: what a browser would send back on the next request.
export const cookieJar = () => {
  const values = new Map<string, string>();

  return {
    // Reads Clear-Site-Data and every Set-Cookie header. An expired cookie (Max-Age=0) is removed.
    store: (response: Response) => {
      if (/"(?:cookies|\*)"/u.test(response.headers.get("clear-site-data") ?? "")) {
        values.clear();
      }

      for (const header of response.headers.getSetCookie()) {
        const [pair = ""] = header.split(";");
        const separator = pair.indexOf("=");
        const name = pair.slice(0, separator);

        if (/max-age=0/iu.test(header)) {
          values.delete(name);
        } else {
          values.set(name, pair.slice(separator + 1));
        }
      }
    },
    header: (): string => [...values].map(([name, value]) => `${name}=${value}`).join("; "),
    has: (name: string): boolean => values.has(name),
  };
};

export const setCookieFor = (response: Response, name: string): string =>
  response.headers.getSetCookie().find((header) => header.startsWith(name)) ?? "";
