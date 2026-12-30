const { createClient } = require('@supabase/supabase-js')

const SERVER_CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  SERVER_CLIENT_OPTIONS
)

function createSupabaseAuthClient() {
  return createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_KEY,
    SERVER_CLIENT_OPTIONS
  )
}

supabase.createSupabaseAuthClient = createSupabaseAuthClient

module.exports = supabase