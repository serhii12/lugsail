import { createFileRoute, redirect } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Page, Title } from "../ui/primitives.tsx";

// Shown only when sign-in is off. Put the first public page here.
const Start = () => {
  const t = useTranslations("app");

  return (
    <Page>
      <Title>{t("name")}</Title>
    </Page>
  );
};

export const Route = createFileRoute("/")({
  beforeLoad: ({ context }) => {
    if (context.hasSignIn) {
      throw redirect({ to: "/home" });
    }
  },
  component: Start,
});
