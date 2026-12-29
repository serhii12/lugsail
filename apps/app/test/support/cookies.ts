export const SESSION = "__Host-lugsail_session";

export const LOGIN = "__Host-lugsail_login";

export const cookieJar = () => {
  const values = new Map<string, string>();

  return {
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
