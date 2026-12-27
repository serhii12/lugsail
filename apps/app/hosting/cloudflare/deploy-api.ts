// What the checks before a deploy share: a question to Cloudflare, and the answer for a person.
export interface Verdict {
  // Each one stops the deploy.
  readonly problems: ReadonlyArray<string>;
  // What a person has to look at. The deploy goes on.
  readonly notes: ReadonlyArray<string>;
}

export const PASS: Verdict = { problems: [], notes: [] };

export const refuse = (problem: string): Verdict => ({ problems: [problem], notes: [] });

export const tell = (note: string): Verdict => ({ problems: [], notes: [note] });

// Over HTTP, for what `cf` has no command or no short answer for. Throws when the token has no right to it.
export const askCloudflare = async (path: string, env: NodeJS.ProcessEnv): Promise<string> => {
  const base = env["CLOUDFLARE_API_BASE_URL"] ?? "https://api.cloudflare.com/client/v4";

  const response = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${env["CLOUDFLARE_API_TOKEN"] ?? ""}` },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Cloudflare answered HTTP ${response.status}.`);
  }

  return response.text();
};
