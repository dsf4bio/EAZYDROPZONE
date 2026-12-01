// Public configuration. The anon key is designed to be public: data is protected
// by the Row Level Security policies in supabase/migrations.
export const SUPABASE_URL = 'https://hazsagekjopuvxknqoxa.supabase.co';
export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhhenNhZ2Vram9wdXZ4a25xb3hhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTI4NTU0OTEsImV4cCI6MjA2ODQzMTQ5MX0.YtDigClmc8xm_Mdm83T9o7FNlZ_7FmvTUmXTcwtrYQ8';

export const APP_NAME = 'EasyDropZone';

// Text shown inside the wallet's signature dialog.
export const SIGN_IN_STATEMENT =
  'Sign in to EasyDropZone. This signature is free: it sends no transaction and gives no access to your funds.';

export const LOGIN_PAGE = '/';
export const DASHBOARD_PAGE = '/dashboard';

// "Connect X" (link an X account, +10 $EDZ). Needs an app in the X Developer
// Portal + the X / Twitter (OAuth 2.0) provider and "Allow manual linking" in
// Supabase. Off: posts on X are still verified through the invite code.
export const X_CONNECT_ENABLED = false;
