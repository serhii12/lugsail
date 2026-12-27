import { describe, expect, it } from "vite-plus/test";

const ISSUER = "https://login.harbor.example/";

type Run = (statement: string) => Promise<ReadonlyArray<object>>;

export interface IdentityDatabase {
  // With the rights of the app.
  readonly run: Run;
  // Whether this database can keep the app from writing `link_note`.
  readonly keepsLinksFromApp: boolean;
}

interface Row {
  readonly issuer?: string;
  readonly subject?: string;
  readonly userId?: string;
  readonly note?: string;
}

const insert = ({
  issuer = ISSUER,
  subject = crypto.randomUUID(),
  userId = crypto.randomUUID(),
  note,
}: Row): string =>
  note === undefined
    ? `INSERT INTO identities (issuer, subject, user_id) VALUES ('${issuer}', '${subject}', '${userId}')`
    : `INSERT INTO identities (issuer, subject, user_id, link_note)
       VALUES ('${issuer}', '${subject}', '${userId}', '${note}')`;

// What the database itself refuses, whatever the code of the app does.
export const identityDatabaseContract = (database: () => IdentityDatabase) => {
  const isTaken = (statement: string): Promise<boolean> =>
    database()
      .run(statement)
      .then(
        () => true,
        () => false,
      );

  describe("the database of the identities", () => {
    it("takes a first identity, and no second user for it", async () => {
      const subject = crypto.randomUUID();

      expect([await isTaken(insert({ subject })), await isTaken(insert({ subject }))]).toEqual([
        true,
        false,
      ]);
    });

    it("refuses a second first identity for one user", async () => {
      const userId = crypto.randomUUID();
      const second = insert({ userId, issuer: "https://login.quay.example/" });

      expect([await isTaken(insert({ userId })), await isTaken(second)]).toEqual([true, false]);
    });

    it.each([
      ["a user ID of a provider", { userId: "person|ana" }],
      ["a user ID in upper case", { userId: crypto.randomUUID().toUpperCase() }],
      ["an issuer with no https", { issuer: "http://login.harbor.example/" }],
      ["a subject that is too long", { subject: "a".repeat(256) }],
      ["an empty subject", { subject: "" }],
    ])("refuses %s", async (_case, row) => {
      expect(await isTaken(insert(row))).toBe(false);
    });

    it("never changes or removes one", async () => {
      const subject = crypto.randomUUID();
      const where = `WHERE subject = '${subject}'`;

      await database().run(insert({ subject }));

      const taken = [
        await isTaken(`UPDATE identities SET user_id = '${crypto.randomUUID()}' ${where}`),
        await isTaken(`UPDATE identities SET link_note = 'mine' ${where}`),
        await isTaken(`DELETE FROM identities ${where}`),
      ];

      expect(taken).toEqual([false, false, false]);
      expect(await database().run(`SELECT user_id FROM identities ${where}`)).toHaveLength(1);
    });

    it("lets the app tie no identity to a user, where the database has roles", async () => {
      expect(await isTaken(insert({ note: "checked by nobody" }))).toBe(
        !database().keepsLinksFromApp,
      );
    });
  });
};
