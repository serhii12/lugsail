import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "use-intl";

import { layout } from "../../client/ui/layout.ts";
import { Title } from "../../client/ui/primitives.tsx";

interface FailedProps {
  readonly title: string;
  readonly text: string | null;
  readonly payAt: string | null;
}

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
