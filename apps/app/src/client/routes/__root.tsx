import * as stylex from "@stylexjs/stylex";
// client: the root route. Its context carries the two things every loader needs.
import { type QueryClient, useQueryErrorResetBoundary } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  type ErrorComponentProps,
  Link,
  Outlet,
  useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { type Api, ApiError } from "../api.ts";
import { useProblemText } from "../error-text.ts";
import { isolate } from "../ui/isolate.ts";
import { layout } from "../ui/layout.ts";
import { Alert, Button, Card, Muted, Page, Title } from "../ui/primitives.tsx";

export interface RouterContext {
  readonly queryClient: QueryClient;
  readonly api: Api;
  // False for an app with only public actions. Then the sign-in page and the pages behind it are
  // not found.
  readonly hasSignIn: boolean;
}

const NotFound = () => {
  const t = useTranslations("notFound");

  return (
    <Page>
      <Title>{t("title")}</Title>
      <Link to="/" {...stylex.props(layout.link)}>
        {t("goHome")}
      </Link>
    </Page>
  );
};

// The trace ID lets support find the server log line for this exact failure.
//
// Try again: the query error is reset when this screen shows, so invalidate() runs the
// loaders again and they fetch fresh data (TanStack Router docs, external data loading).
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
        {problem === null ? null : (
          <Muted>{t.rich("reference", { id: problem.traceId, code: isolate })}</Muted>
        )}
      </Card>
    </Page>
  );
};

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: ErrorScreen,
});
