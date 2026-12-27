import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "use-intl";

import { layout } from "../../client/ui/layout.ts";
import { Title } from "../../client/ui/primitives.tsx";

interface FailedProps {
  readonly title: string;
  // Null when the title says it all.
  readonly text: string | null;
  readonly payAt: string | null;
}

// For a page made from data that could not be made.
export const Failed = ({ title, text, payAt }: FailedProps) => {
  const t = useTranslations("error");

  return (
    <>
      <Title>{title}</Title>
      {text === null ? null : <p>{text}</p>}
      {payAt === null ? null : (
        <a href={payAt} {...stylex.props(layout.link)}>
          {t("payNow")}
        </a>
      )}
    </>
  );
};
