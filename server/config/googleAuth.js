/*
 * "Continue with Google" for customers (docs/GOOGLE-LOGIN.md). GOOGLE_CLIENT_ID is the public client ID of a "Web application"
 * OAuth client. It is not a secret; this sign-in uses no client secret. Empty or malformed = the button is not shown and the
 * endpoints answer 503.
 */
const CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

export const googleClientId = () => {
  const id = (process.env.GOOGLE_CLIENT_ID || '').trim();
  return CLIENT_ID.test(id) ? id : '';
};
