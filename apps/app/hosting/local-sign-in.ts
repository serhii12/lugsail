import { SIGN_IN } from "../settings.ts";

const [first] = SIGN_IN ?? [];

export const LOCAL_SIGN_IN = {
  AUTH_PROVIDERS: JSON.stringify([
    {
      ...first,
      issuer: "https://idp.e2e/",
      jwksUrl: "https://idp.e2e/jwks",
      idTokenAlgorithm: "ES256",
      registration: "open",
    },
  ]),
  AUTH_CLIENT_SECRET: "e2e-client-secret",
};
