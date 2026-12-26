import * as stylex from "@stylexjs/stylex";
// client: sign-in. The link is a full-page navigation to the Worker, which redirects to the
// identity provider. No password or token ever touches this page.
import { createFileRoute, notFound } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { layout } from "../ui/layout.ts";
import { Alert, Card, Muted, Page, Title } from "../ui/primitives.tsx";

type SignInError = "expired" | "failed";

interface SignInSearch {
  error?: SignInError | undefined;
  returnTo?: string | undefined;
}

// Only a path on this site. The server checks again before it redirects.
const SAFE_PATH = /^\/(?![/\\])[^\s\p{Cc}\\]*$/u;

// The router merges this over the raw search, so a refused value must be set to undefined. A
// key that is left out keeps its raw value.
const parseSearch = (search: Readonly<Record<string, string | undefined>>): SignInSearch => ({
  error:
    search["error"] === "expired" || search["error"] === "failed" ? search["error"] : undefined,
  returnTo: SAFE_PATH.test(search["returnTo"] ?? "") ? search["returnTo"] : undefined,
});

const SignIn = () => {
  const t = useTranslations("signIn");
  const { error, returnTo = "/home" } = Route.useSearch();

  return (
    <Page>
      <Card>
        <Title>{t("title")}</Title>
        <Muted>{t("hint")}</Muted>
        {error === undefined ? null : <Alert>{t(error)}</Alert>}
        <a
          href={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
          {...stylex.props(layout.link)}
        >
          {t("continue")}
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
