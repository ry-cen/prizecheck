// The stream-gateway stub with two additions: every session lookup writes `session-lookup` to stderr, so a test can show
// that a request never reached the lookup, and every read of RIFTBOUND_INTERNAL_AUTH_SECRET writes `riftbound-key-read`,
// so a test can show the gateway never reads Riftbound's key while Riftbound is off. Only the session adapter is
// replaced; the real HTTP server and fetch run.
import { registerHooks } from "node:module";
const env = process.env;
process.env = new Proxy(env, {
  get(target, name) {
    if (name === "RIFTBOUND_INTERNAL_AUTH_SECRET")
      console.error("riftbound-key-read");
    return Reflect.get(target, name);
  },
});
const source = `
export const auth = {api: {getSession: async ({headers}) => {
  console.error('session-lookup');
  return headers.get('cookie') === 'session=fixture' ? {user:{id:'stream-reader'}} : null;
}}};
auth.$context = Promise.resolve({authCookies: {sessionToken: {name: 'session'}}});
export const budgetedAuth = auth;
export const emailSignIn = true;
export const providers = [];
export const pool = {query: async () => ({rows:[]})};
export const budgetedLookupPool = pool;
export const rateLimits = {};
export const publicSignup = {};
export const removeSignIn = {};
export const SIGN_IN_PAGE = '/sign-in';
`;
registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === "./auth.js" &&
      context.parentURL?.endsWith("/auth/src/server.ts")
    )
      return {
        url: `data:text/javascript,${encodeURIComponent(source)}`,
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});
