import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;

// Dev only: when VITE_FUNCTIONS_URL is set (in .env.development.local), Edge Function calls go
// to a copy running on this machine instead of the deployed one. Everything else still uses
// the real project. See "Test the AI optimizer locally" in the README.
const localFunctionsUrl = import.meta.env.DEV ? import.meta.env.VITE_FUNCTIONS_URL : undefined;
const functionsPrefix = `${supabaseUrl}/functions/v1/`;

export const supabase = createClient(
  supabaseUrl,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  localFunctionsUrl
    ? {
        global: {
          fetch: (input, init) =>
            typeof input === "string" && input.startsWith(functionsPrefix)
              ? fetch(localFunctionsUrl + input.slice(functionsPrefix.length), init)
              : fetch(input, init),
        },
      }
    : {},
);
