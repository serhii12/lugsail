import type { Version } from "./cloud.ts";

// What a rollback reads out of the list of versions. The list has the newest first.
type Versions = ReadonlyArray<Version>;

export const liveIn = (versions: Versions): Versions => versions.filter(({ live }) => live);

export const liveIds = (versions: Versions): ReadonlySet<string> =>
  new Set(liveIn(versions).map(({ id }) => id));

// Two versions can have one commit, such as after a deploy that ran twice.
export const newestOf = (versions: Versions, commit: string): Version | undefined =>
  versions.find((version) => version.commit === commit);

// Whether this commit answers every visitor, and not only a part of them.
export const answersAlone = (versions: Versions, commit: string): boolean => {
  const [first, ...others] = liveIn(versions);

  return first?.commit === commit && others.length === 0;
};
