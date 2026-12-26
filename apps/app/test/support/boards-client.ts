import { boardsApp, type Plans } from "./boards.ts";
import { requestsTo } from "./requests.ts";
import { testApp } from "./server.ts";

export { codeOf, type Sent } from "./requests.ts";

export const setup = (plans?: Plans) => {
  const { dependencies, idp } = testApp();
  const boards = boardsApp(dependencies, plans);

  return { ...boards, ...requestsTo(boards.app, idp) };
};
