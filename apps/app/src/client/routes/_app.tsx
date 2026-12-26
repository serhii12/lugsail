import * as stylex from "@stylexjs/stylex";
// client: the signed-in area. beforeLoad asks the server who we are. A 401 sends the user
// to sign-in and brings them back here after.
import { focusManager, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { isApiError } from "../api.ts";
import { meQuery } from "../queries.ts";
import { color, font, space } from "../styles/tokens.stylex.ts";
import { layout } from "../ui/layout.ts";
import { Button } from "../ui/primitives.tsx";

const styles = stylex.create({
  bar: {
    backgroundColor: color.surface,
    boxShadow: `0 1px 0 ${color.line}`,
    fontFamily: font.body,
    paddingBlock: space.s2,
    paddingInline: space.s4,
  },
  brand: { color: color.ink, fontWeight: 700 },
  user: { color: color.ink3, fontSize: font.size14 },
});

const AppLayout = () => {
  const t = useTranslations("app");
  const { api, pageUser, queryClient } = Route.useRouteContext();
  const { data: me } = useSuspenseQuery(meQuery(api));

  // Someone may have signed in or out in another tab. Not refetchOnWindowFocus: that waits for a
  // question that is already on its way, and its answer can be from before.
  useEffect(
    () =>
      focusManager.subscribe((isFocused) => {
        if (isFocused) {
          void queryClient.invalidateQueries(meQuery(api));
        }
      }),
    [api, queryClient],
  );

  return (
    <>
      <header {...stylex.props(styles.bar)}>
        <div {...stylex.props(layout.row, layout.between)}>
          <span {...stylex.props(styles.brand)}>{t("name")}</span>
          <div {...stylex.props(layout.row)}>
            <span {...stylex.props(styles.user)}>{me.userId}</span>
            {/* A real form POST: the browser adds Origin and Sec-Fetch-Site for the CSRF check. */}
            <form method="post" action="/auth/logout">
              <input type="hidden" name="page-user" value={pageUser.encoded()} />
              <Button type="submit" variant="quiet">
                {t("signOut")}
              </Button>
            </form>
          </div>
        </div>
      </header>
      <Outlet />
    </>
  );
};

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    if (!context.hasSignIn) {
      throw notFound();
    }

    try {
      const me = await context.queryClient.query(meQuery(context.api));

      context.pageUser.remember(me.userId);

      return { me };
    } catch (error) {
      if (error instanceof Error && isApiError(error, 401)) {
        throw redirect({ to: "/signin", search: { returnTo: location.href } });
      }

      throw error;
    }
  },
  component: AppLayout,
});
