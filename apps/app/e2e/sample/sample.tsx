import { useActionState } from "react";
import { useLocale } from "use-intl";
import { createTranslator } from "use-intl/core";

import { ApiError, call, createApi } from "../../src/client/api.ts";
import { useFieldErrorText } from "../../src/client/error-text.ts";
import { useFormat } from "../../src/client/language.ts";
import { Alert, Button, Card, Muted, Page, Title } from "../../src/client/ui/primitives.tsx";
import type { FieldIssue } from "../../src/server/foundation/field-issues.ts";
import ar from "../../test/messages/ar.json";
import en from "../../test/messages/en.json";
import es from "../../test/messages/es.json";
import ja from "../../test/messages/ja.json";

const SAMPLES = new Map<string, Pick<typeof en, "sample">>(Object.entries({ ar, en, es, ja }));

// One count for each of the six Arabic forms.
const COUNTS = [0, 1, 2, 3, 11, 100];

const PAID_AT = new Date("2026-12-26T20:00:00Z");

const api = createApi();

// The API refuses this amount, and says why in a code.
const send = async (_issues: ReadonlyArray<FieldIssue>, form: FormData) => {
  try {
    await call(
      api.events.$post({
        json: {
          name: "LCP",
          value: Number(form.get("amount")),
          rating: "good",
          navigationType: "navigate",
          route: "/",
        },
      }),
    );

    return [];
  } catch (error) {
    return error instanceof ApiError ? (error.problem?.errors ?? []) : [];
  }
};

export const Sample = () => {
  const language = useLocale();
  const { sample } = SAMPLES.get(language) ?? en;
  const t = createTranslator({ locale: language, messages: sample });
  const format = useFormat();
  const fieldErrorText = useFieldErrorText();
  const [issues, action] = useActionState(send, []);

  return (
    <Page>
      <Title>{t("title")}</Title>
      <Card>
        <ul>
          {COUNTS.map((count) => (
            <li key={count}>{t("invites", { name: "Ana", count })}</li>
          ))}
        </ul>
      </Card>
      <Card>
        <p>{t("price", { price: format.money(12, "USD") })}</p>
        <p>{t("date", { date: format.date(PAID_AT) })}</p>
        <p>{t("people", { people: format.list(["Ana", "Raj", "Yui"]) })}</p>
      </Card>
      <Card>
        <form action={action}>
          <label>
            <Muted>{t("amount")}</Muted>
            <input name="amount" type="number" defaultValue={700_000} />
          </label>{" "}
          <Button type="submit">{t("send")}</Button>
        </form>
        {issues.map((issue) => (
          <Alert key={issue.field}>{fieldErrorText(issue)}</Alert>
        ))}
      </Card>
    </Page>
  );
};
