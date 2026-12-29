/**
 * The Dockerfile rewrites this to `true` before it compiles the server, so `NODE_ENV` cannot bring
 * development attestation back on a published image. It is no defence against code run inside one.
 */
export const RELEASE_BUILD: boolean = false;
