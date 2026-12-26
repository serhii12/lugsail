import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "use-intl";

import { SIGN_IN } from "../../settings.ts";
import { layout } from "../client/ui/layout.ts";
import { Title } from "../client/ui/primitives.tsx";
import { reports } from "./names.ts";

export const Landing = () => {
  const t = useTranslations("landing");

  return (
    <>
      <Title>{t("title")}</Title>
      <p>{t("description")}</p>
      {SIGN_IN === null ? null : (
        <a href="/home" {...reports("app_opened")} {...stylex.props(layout.link)}>
          {t("openApp")}
        </a>
      )}
    </>
  );
};
