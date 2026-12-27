import { BOT_CHECK, EMAIL, PAYMENTS, SUPPORT_EMAIL } from "../settings.ts";
import { declaredEmails } from "../src/server/business/email/email.ts";
import { costProblems } from "./cost-rules.ts";
import { emailProblems } from "./email-rules.ts";
import { isUsed, priceProblems } from "./price-rules.ts";
import { BUSINESS, readFeatures } from "./system-map.ts";

// What settings.ts misses for the features of the app, on any host.
export const featureProblems = async (): Promise<ReadonlyArray<string>> => {
  // Reading them also declares their mails.
  const features = await readFeatures(BUSINESS);
  const sells = PAYMENTS !== null;

  const used = features.map(({ actions }) => ({
    actions: actions.filter(({ name }) => isUsed(name, sells)),
  }));

  const mails = [...declaredEmails().keys()].filter((name) => isUsed(name, sells));

  return [
    ...emailProblems({ email: EMAIL, support: SUPPORT_EMAIL }, mails),
    ...costProblems(used, BOT_CHECK),
    ...priceProblems(features, sells),
  ];
};
