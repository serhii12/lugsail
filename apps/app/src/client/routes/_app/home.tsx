// client: the signed-in home page. It shows who the server says you are.
import { createFileRoute } from "@tanstack/react-router";

import { Card, Muted, Page, Title } from "../../ui/primitives.tsx";

const HomePage = () => {
  const { me } = Route.useRouteContext();

  return (
    <Page>
      <Title>Home</Title>
      <Card>
        <Muted>Signed in as {me.userId}</Muted>
      </Card>
    </Page>
  );
};

export const Route = createFileRoute("/_app/home")({ component: HomePage });
