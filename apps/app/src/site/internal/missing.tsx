import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "use-intl";

import { layout } from "../../client/ui/layout.ts";
import { Title } from "../../client/ui/primitives.tsx";

export const Missing = ({ home }: { readonly home: string }) => {
  const t = useTranslations("notFound");

  return (
    <>
      <Title>{t("title")}</Title>
      <a href={home} {...stylex.props(layout.link)}>
        {t("goHome")}
      </a>
    </>
  );
};
