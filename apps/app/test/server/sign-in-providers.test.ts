import { SIGN_IN } from "../../settings.ts";
import { signInContract } from "../contracts/sign-in.ts";
import { PROVIDER } from "../support/idp.ts";

for (const provider of SIGN_IN ?? []) {
  signInContract(`${provider.issuer} of settings.ts`, provider);
}

signInContract("an issuer with RS256", { ...PROVIDER, idTokenAlgorithm: "RS256" });

signInContract("an issuer with ES256", PROVIDER);

// `new URL(issuer).href` adds the slash, so a path that uses it makes a second user of one person.
signInContract("an issuer with no last slash", { ...PROVIDER, issuer: "https://idp.test" });

signInContract("an issuer with EdDSA and a path", {
  ...PROVIDER,
  issuer: "https://idp.test/api/auth",
  jwksUrl: "https://idp.test/api/auth/jwks",
  idTokenAlgorithm: "EdDSA",
});
