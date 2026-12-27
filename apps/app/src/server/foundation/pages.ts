// Cuts a long list into pages. A page starts after the last ID of the page before it.
import { Schema } from "effect";

const PAGE_SIZE = 50;

// The most that one page holds. The output of an action that gives a page has this limit too.
export const MAX_PAGE_SIZE = 100;

export const PageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PAGE_SIZE }));

export interface PageOf<Id> {
  readonly after: Id | null;
  readonly limit: number;
}

export interface Page<Id, Item> {
  readonly items: ReadonlyArray<Item>;
  // The ID to continue after, or null on the last page.
  readonly next: Id | null;
}

export interface Asked<Id> {
  readonly after?: Id;
  readonly limit?: number;
}

// Asks for one item more than the page holds, to learn whether there is a next page.
export const pageFrom = <Id>({ after, limit = PAGE_SIZE }: Asked<Id>): PageOf<Id> => ({
  after: after ?? null,
  limit: limit + 1,
});

export const cutPage = <Id, Item>(
  items: ReadonlyArray<Item>,
  { limit }: PageOf<Id>,
  idOf: (item: Item) => Id,
): Page<Id, Item> => {
  const page = items.slice(0, limit - 1);
  const last = page.at(-1);

  return { items: page, next: items.length < limit || last === undefined ? null : idOf(last) };
};
