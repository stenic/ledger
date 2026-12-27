import { render, screen } from "@testing-library/react";
import { OidcClient } from "oidc-client-ts";
import { AuthProvider, useAuth } from "react-oidc-context";
import { webcrypto } from "crypto";
import { TextDecoder, TextEncoder } from "util";

const authority = "https://idp.example.com";
const settings = {
  authority,
  client_id: "ledger-ui",
  redirect_uri: "http://localhost/",
};

const encode = (data: object) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");
const idToken = [
  encode({ alg: "none" }),
  encode({
    iss: authority,
    aud: "ledger-ui",
    sub: "1",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    preferred_username: "alice",
  }),
  "signature",
].join(".");

const tokenRequests: URLSearchParams[] = [];

beforeAll(() => {
  // jsdom has no web crypto, browsers do in a secure context.
  Object.defineProperty(window, "crypto", { value: webcrypto });
  Object.assign(window, { TextDecoder, TextEncoder });

  const respond = (body: object) => ({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  (window as any).fetch = async (input: any, init: any) => {
    const url = String(input?.url ?? input);
    if (url === `${authority}/.well-known/openid-configuration`) {
      return respond({
        issuer: authority,
        authorization_endpoint: `${authority}/authorize`,
        token_endpoint: `${authority}/token`,
      });
    }
    if (url === `${authority}/token`) {
      tokenRequests.push(new URLSearchParams(String(init.body)));
      return respond({
        access_token: "access-token",
        id_token: idToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    throw new Error(`unexpected request to ${url}`);
  };
});

const User = () => {
  const auth = useAuth();
  if (auth.error) return <p>error: {auth.error.message}</p>;
  if (!auth.isAuthenticated) return <p>signed out</p>;
  return (
    <p>
      {auth.user?.profile.preferred_username} {auth.user?.access_token}
    </p>
  );
};

test("completes the authorization code flow with PKCE", async () => {
  // "si:r" marks a redirect sign-in, as set by signinRedirect.
  const { url } = await new OidcClient(settings).createSigninRequest({
    request_type: "si:r",
  });
  const request = new URL(url).searchParams;
  expect(request.get("code_challenge_method")).toBe("S256");
  expect(request.get("code_challenge")).toBeTruthy();

  window.history.pushState({}, "", `/?code=abc&state=${request.get("state")}`);
  const onSigninCallback = jest.fn();
  render(
    <AuthProvider {...settings} onSigninCallback={onSigninCallback}>
      <User />
    </AuthProvider>
  );

  expect(await screen.findByText("alice access-token")).toBeInTheDocument();
  expect(onSigninCallback).toHaveBeenCalled();
  expect(tokenRequests).toHaveLength(1);
  expect(tokenRequests[0].get("code")).toBe("abc");
  expect(tokenRequests[0].get("code_verifier")).toBeTruthy();
});
