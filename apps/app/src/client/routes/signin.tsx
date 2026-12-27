import * as stylex from "@stylexjs/stylex";
// client: sign-in. The link is a full-page navigation to the server, which redirects to the
// identity provider. No password or token ever touches this page.
import { createFileRoute, notFound } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { layout } from "../ui/layout.ts";
import { Alert, Card, Muted, Page, Title } from "../ui/primitives.tsx";

type SignInError = "expired" | "failed" | "session-changed";

const ERRORS: ReadonlyArray<SignInError> = ["expired", "failed", "session-changed"];

interface SignInSearch {
  error?: SignInError | undefined;
  returnTo?: string | undefined;
}

// Only a path on this site. The server checks again before it redirects.
const SAFE_PATH = /^\/(?![/\\])[^\s\p{Cc}\\]*$/u;

// The router merges this over the raw search, so a refused value must be set to undefined. A
// key that is left out keeps its raw value.
const parseSearch = (search: Readonly<Record<string, string | undefined>>): SignInSearch => ({
  error: ERRORS.find((error) => error === search["error"]),
  returnTo: SAFE_PATH.test(search["returnTo"] ?? "") ? search["returnTo"] : undefined,
});

const SignIn = () => {
  const t = useTranslations("signIn");
  const { error, returnTo = "/home" } = Route.useSearch();
  // A sign-out from an old page ends nothing, because the session is of another account by now.
  const isStillSignedIn = error === "session-changed";

  return (
    <Page>
      <Card>
        <Title>{t("title")}</Title>
        {isStillSignedIn ? null : <Muted>{t("hint")}</Muted>}
        {error === undefined ? null : <Alert>{t(error)}</Alert>}
        <a
          href={isStillSignedIn ? "/home" : `/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
          {...stylex.props(layout.link)}
        >
          {t(isStillSignedIn ? "openApp" : "continue")}
        </a>
      </Card>
    </Page>
  );
};

export const Route = createFileRoute("/signin")({
  validateSearch: parseSearch,
  beforeLoad: ({ context }) => {
    if (!context.hasSignIn) {
      throw notFound();
    }
  },
  component: SignIn,
});
