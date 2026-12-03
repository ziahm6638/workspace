import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { inferAdditionalFields, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Same origin as the page, so no base URL is needed.
export const authClient = createAuthClient({
  plugins: [
    inferAdditionalFields({ user: { handle: { type: "string", required: false } } }),
    // When a backend sent the browser here to sign in, this sends it back afterwards.
    oauthProviderClient(),
    // Codes from an authenticator app, at sign-in and in Settings.
    twoFactorClient(),
  ],
});
