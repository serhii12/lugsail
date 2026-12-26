// client: the signed-in home page. It shows who the server says you are.
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { isolate } from "../../ui/isolate.ts";
import { Card, Muted, Page, Title } from "../../ui/primitives.tsx";

const HomePage = () => {
  const t = useTranslations("home");
  const { me } = Route.useRouteContext();

  return (
    <Page>
      <Title>{t("title")}</Title>
      <Card>
        <Muted>{t.rich("signedInAs", { name: me.userId, user: isolate })}</Muted>
      </Card>
    </Page>
  );
};

export const Route = createFileRoute("/_app/home")({ component: HomePage });
