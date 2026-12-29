import type { Version } from "./cloud.ts";

// The list has the newest first.
type Versions = ReadonlyArray<Version>;

export const liveIn = (versions: Versions): Versions => versions.filter(({ live }) => live);

export const liveIds = (versions: Versions): ReadonlySet<string> =>
  new Set(liveIn(versions).map(({ id }) => id));

export const newestOf = (versions: Versions, commit: string): Version | undefined =>
  versions.find((version) => version.commit === commit);

export const answersAlone = (versions: Versions, commit: string): boolean => {
  const [first, ...others] = liveIn(versions);

  return first?.commit === commit && others.length === 0;
};
