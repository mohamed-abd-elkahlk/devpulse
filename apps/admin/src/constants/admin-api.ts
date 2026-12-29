/** CSRF defence for admin BFF mutations: a custom header (forces a CORS
 *  preflight cross-origin) with this value, required by every BFF handler. */
export const ADMIN_CSRF_HEADER = "x-admin-csrf";
export const ADMIN_CSRF_VALUE = "devpulse-admin";
