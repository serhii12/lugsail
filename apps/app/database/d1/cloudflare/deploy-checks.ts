// A UUID that is not all zeros, which is the value before a database exists.
const REAL_ID = /^(?=.*[1-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export const idProblems = (id: string): ReadonlyArray<string> =>
  REAL_ID.test(id)
    ? []
    : [
        "The production D1 ID is not a real one. Create the database, then put its ID in database/d1/cloudflare/binding.ts.",
      ];
