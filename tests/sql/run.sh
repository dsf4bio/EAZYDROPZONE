#!/usr/bin/env bash
# Runs the migration twice on a throw-away local Postgres and checks its behaviour.
# Usage: tests/sql/run.sh   (needs Postgres binaries: initdb, pg_ctl, psql)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1)}"
TMP="$(mktemp -d)"
trap '"$BIN/pg_ctl" -D "$TMP/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
"$BIN/initdb" -D "$TMP/data" -U postgres >/dev/null
"$BIN/pg_ctl" -D "$TMP/data" -o "-k $TMP -p 54329 -c listen_addresses=''" -l "$TMP/log" start >/dev/null
PSQL=(psql -h "$TMP" -p 54329 -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -c "create database t" postgres
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/supabase_stub.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/legacy_schema.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130_wallet_mvp.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130_wallet_mvp.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130b_auto_fill.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130b_auto_fill.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130c_edz_points.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130c_edz_points.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130d_edz_project_created.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130d_edz_project_created.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130e_donations_streak.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130e_donations_streak.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130f_anti_abuse.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261130f_anti_abuse.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201g_manual_claims.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201g_manual_claims.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201h_donation_1000.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201h_donation_1000.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201i_referrals_shares.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201i_referrals_shares.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201j_x_account.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201j_x_account.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201k_x_optional.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201k_x_optional.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201l_referral_on_create.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261201l_referral_on_create.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202m_donation_intents.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202m_donation_intents.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202n_delete_rules.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202n_delete_rules.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261203o_telegram.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261203o_telegram.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261203p_telegram_auth_counts.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261203p_telegram_auth_counts.sql"   # idempotent
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/edz_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/donation_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/abuse_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/referral_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/intent_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/delete_checks.sql"
"${PSQL[@]}" -d t -f "$ROOT/tests/sql/telegram_checks.sql"
