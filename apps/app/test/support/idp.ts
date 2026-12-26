// The fake IdP for in-process tests. Same implementation as the e2e Worker uses.
import { createFakeIdp as createIdp } from "../../src/server/e2e/fake-idp.ts";

export const IDP_ISSUER = "https://idp.test/";
export const CLIENT_ID = "lugsail";
export const CLIENT_SECRET = "test-client-secret";

export const createFakeIdp = () =>
  createIdp({
    issuer: IDP_ISSUER,
    authorizationEndpoint: `${IDP_ISSUER}authorize`,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
  });
