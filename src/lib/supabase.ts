import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

/** Server-side client (service role). Null when Supabase isn't configured. */
export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

/**
 * Without Supabase, `next dev` can still create and run rooms locally (pair it with
 * DEV_ALLOW_UNVERIFIED_HOSTS=1 on the party server). Never in a production build.
 */
export const devRoomsAllowed = !supabase && process.env.NODE_ENV !== "production";
