import { createClient } from "https://esm.sh/@supabase/supabase-js@2.105.0";

const SUPABASE_URL = "https://pcgbxrvlxufmsjhzksvb.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_8vqDVUFK44wCcetXgXL6mg_dsTQzeNP";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    experimental: { passkey: true }
  }
});
