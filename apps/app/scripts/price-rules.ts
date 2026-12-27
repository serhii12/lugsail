import { paymentsProblem } from "../src/server/app/settings-rules.ts";
import { ONLY_FOR_SALES } from "../src/server/business/orders/orders.ts";

interface Feature {
  readonly actions: ReadonlyArray<{
    readonly name: string;
    readonly price?: { readonly amount: number };
  }>;
}

export const priceProblems = (
  features: ReadonlyArray<Feature>,
  areOn: boolean,
): ReadonlyArray<string> => {
  const priced = features.flatMap(({ actions }) =>
    actions.flatMap(({ name, price }) => (price === undefined ? [] : [name])),
  );

  const wrong = paymentsProblem(areOn, priced);

  return wrong === undefined ? [] : [`PAYMENTS in settings.ts ${wrong}.`];
};

// Whether the app uses an action or a mail with this name.
export const isUsed = (name: string, sells: boolean): boolean => sells || !ONLY_FOR_SALES.has(name);
