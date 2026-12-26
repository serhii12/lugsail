import { useTranslations } from "use-intl";

import { Title } from "../../client/ui/primitives.tsx";

// For a page made from data that could not be made.
export const Failed = ({ isLimit }: { readonly isLimit: boolean }) => {
  const t = useTranslations();

  return (
    <>
      <Title>{t("error.title")}</Title>
      <p>{t(isLimit ? "problem.rate-limited" : "problem.internal")}</p>
    </>
  );
};
