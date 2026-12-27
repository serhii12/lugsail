// Narrows a typed client response to one status. Fails the test with the body otherwise.
// Tests assert after this call, never inside a branch.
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
