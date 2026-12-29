export function assertStatus<R extends { readonly status: number }, S extends R["status"]>(
  response: R,
  status: S,
): asserts response is Extract<R, { readonly status: S }> {
  if (response.status !== status) {
    throw new Error(`Expected HTTP ${status}, got ${response.status}`);
  }
}

// Response.json has another type on each host.
export const jsonOf = async <T>(response: Response): Promise<T> =>
  JSON.parse(await response.text());

export const redirectOf = async (response: Response): Promise<URL> => {
  const location = response.headers.get("location");

  if (location === null) {
    throw new Error(`Expected a redirect, got HTTP ${response.status}: ${await response.text()}`);
  }

  return new URL(location);
};
