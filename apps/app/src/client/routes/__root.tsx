import * as stylex from "@stylexjs/stylex";
import { type QueryClient, useQueryErrorResetBoundary } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  type ErrorComponentProps,
  Outlet,
  useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { type Api, ApiError } from "../api.ts";
import { useProblemText } from "../error-text.ts";
import type { PageUser } from "../page-user.ts";
import { layout } from "../ui/layout.ts";
import { Alert, Button, Card, Muted, Page, Title } from "../ui/primitives.tsx";

export interface RouterContext {
  readonly queryClient: QueryClient;
  readonly api: Api;
  readonly pageUser: PageUser;
  readonly hasSignIn: boolean;
}

const NotFound = () => {
  const t = useTranslations("notFound");

  return (
    <Page>
      <Title>{t("title")}</Title>
      <a href="/" {...stylex.props(layout.link)}>
        {t("goHome")}
      </a>
    </Page>
  );
};

// The query error is reset when this screen shows, so invalidate() loads fresh data.
const ErrorScreen = ({ error }: ErrorComponentProps) => {
  const t = useTranslations("error");
  const problemText = useProblemText();
  const problem = error instanceof ApiError ? error.problem : null;
  const router = useRouter();
  const queryErrorResetBoundary = useQueryErrorResetBoundary();

  useEffect(() => {
    queryErrorResetBoundary.reset();
  }, [queryErrorResetBoundary]);

  return (
    <Page>
      <Card>
        <Title>{t("title")}</Title>
        <Alert>{problemText(problem)}</Alert>
        <Button onClick={() => void router.invalidate()}>{t("tryAgain")}</Button>
        {problem === null ? null : <Muted>{t("reference", { id: problem.traceId })}</Muted>}
      </Card>
    </Page>
  );
};

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: ErrorScreen,
});
