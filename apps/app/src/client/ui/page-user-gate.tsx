import { type ReactNode, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";

import type { PageUser } from "../page-user.ts";
import { Alert, Button, Card, Page, Title } from "./primitives.tsx";

interface PageUserGateProps {
  readonly pageUser: PageUser;
  readonly children: ReactNode;
}

// In place of the whole page, because what it shows belongs to the user from before.
export const PageUserGate = ({ pageUser, children }: PageUserGateProps) => {
  const t = useTranslations("userChanged");
  const hasChanged = useSyncExternalStore(pageUser.subscribe, pageUser.hasChanged);

  if (!hasChanged) {
    return children;
  }

  return (
    <Page>
      <Card>
        <Title>{t("title")}</Title>
        <Alert>{t("explain")}</Alert>
        <Button onClick={() => location.reload()}>{t("reload")}</Button>
      </Card>
    </Page>
  );
};
