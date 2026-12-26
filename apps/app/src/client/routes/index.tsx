import { createFileRoute, redirect } from "@tanstack/react-router";

import { Page, Title } from "../ui/primitives.tsx";

// Shown only when sign-in is off. Put the first public page here.
const Start = () => (
  <Page>
    <Title>Lugsail</Title>
  </Page>
);

export const Route = createFileRoute("/")({
  beforeLoad: ({ context }) => {
    if (context.hasSignIn) {
      throw redirect({ to: "/home" });
    }
  },
  component: Start,
});
