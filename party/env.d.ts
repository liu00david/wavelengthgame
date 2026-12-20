interface Env {
  Main: DurableObjectNamespace;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** Local dev only: "1" lets any host token through when Supabase isn't configured. */
  DEV_ALLOW_UNVERIFIED_HOSTS?: string;
}

declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Env extends globalThis.Env {}
}
