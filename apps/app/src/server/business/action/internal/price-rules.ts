import { newPublicId } from "../../../foundation/ids.ts";
import { type Price, Sold } from "../../payments/payments.ts";
import type { Action } from "../action.ts";

const ORIGIN = "https://app.example.com";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency").map((code) => code.toLowerCase()));

// The traces keep the path of a request, and whoever has the ID may read the order.
const isSafePage = (page: Price["page"]): boolean => {
  const id = newPublicId();
  const url = URL.parse(page(id), ORIGIN);

  return (
    url !== null &&
    page(id).startsWith("/") &&
    url.origin === ORIGIN &&
    !url.pathname.includes(id) &&
    [...url.searchParams.values()].includes(id)
  );
};

// The most that an American Express card takes in most currencies. It fits the column, too.
const MAX_AMOUNT = 999_999_999;

const amountProblems = ({ amount, currency, title, page }: Price): ReadonlyArray<string> => [
  ...(Number.isInteger(amount) && amount > 0 && amount <= MAX_AMOUNT
    ? []
    : [
        `price.amount must be a whole number from 1 to ${MAX_AMOUNT}, in the smallest unit of the currency.`,
      ]),
  ...(CURRENCIES.has(currency)
    ? []
    : ["price.currency must be an ISO 4217 code in lower case, such as usd."]),
  ...(title.trim() === "" ? ["price.title must say what the buyer pays for."] : []),
  ...(isSafePage(page)
    ? []
    : [
        "price.page must be a path of this app with the ID in its query string, such as /r?id=<id>.",
      ]),
];

export const priceProblems = (action: Action): ReadonlyArray<string> =>
  action.price === undefined
    ? []
    : [
        ...(action.allowed === "anyone" ? [] : ['an action with a price needs allowed: "anyone".']),
        ...(action.once === true && action.costs === true
          ? []
          : ["an action with a price needs once: true and costs: true."]),
        ...(action.confirm === true ? ["an action with a price cannot have confirm."] : []),
        ...(action.output === Sold
          ? []
          : ["an action with a price needs output: Sold, from payments.ts."]),
        ...(action.refuses.length === 0
          ? []
          : [
              "an action with a price runs no code of its own, so it refuses nothing: refuses: [].",
            ]),
        ...amountProblems(action.price),
      ];
