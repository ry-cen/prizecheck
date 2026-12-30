// Isolate the proxy lifecycle from PostgreSQL and Better Auth. Only the session adapter is replaced;
// the real HTTP server, fetch, stream adapters and response handling run in a child process. Better Auth's handler gives an
// answer Node refuses to send (a control character in its Location and its type).
import { registerHooks } from "node:module";
const source = `
export const auth = {api: {getSession: async ({headers}) =>
  headers.get('cookie') === 'session=fixture' ? {user:{id:'stream-reader'}} : null},
  handler: async () => new Response(null, {status: 302, headers: {location: '/\\u0001', 'content-type': 'x\\u0001'}})};
export const budgetedAuth = auth;
export const emailSignIn = true;
export const providers = [{id: 'fixture', name: 'Fixture', imageHost: 'fixture.invalid'}];
export const pool = {query: async () => ({rows:[]})};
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
