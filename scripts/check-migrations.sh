#!/usr/bin/env bash
# Enforces rules R14 and R15 for every language.
# R14: migrations only add. DROP, RENAME and TRUNCATE fail the check.
# R15: every table with customer data has a scope column: the tenant, or the owner when
#      each user is their own tenant. Default columns: tenant_id, owner_id, user_id.
#      Set SCOPE_COLUMNS to change them, for example SCOPE_COLUMNS="tenant_id".
# Allow one exception per line with a comment: -- allow: <reason>
# Usage: scripts/check-migrations.sh [migrations-dir]
set -euo pipefail

dir="${1:-migrations}"
scope="${SCOPE_COLUMNS:-tenant_id owner_id user_id}"
scope_regex="($(printf '%s' "$scope" | tr -s ' ' '|'))"
if [ ! -d "$dir" ]; then
  echo "check-migrations: no directory '$dir'. Fix: pass the migrations directory as the first argument." >&2
  exit 2
fi

fail=0
shopt -s nullglob
files=("$dir"/*.sql)
if [ "${#files[@]}" -eq 0 ]; then
  echo "check-migrations: no .sql files in '$dir'."
  exit 0
fi

for f in "${files[@]}"; do
  # R14: destructive statements.
  while IFS= read -r hit; do
    echo "$f:$hit: destructive statement. Migrations only add (R14). Fix: drop or rename in a later release, after no code reads the column, and mark the line with '-- allow: <reason>'." >&2
    fail=1
  done < <(grep -n -i -E '(^|[^a-z_])(drop[[:space:]]+(table|column|index|view|constraint)|rename[[:space:]]+(to|column)|truncate)([^a-z_]|$)' "$f" | grep -v -i -- '-- allow:' | cut -d: -f1)

  # R15: each CREATE TABLE block must have a scope column before its closing line.
  # The closing line starts with ')' and ends with ';', so ') STRICT;' and
  # ') WITHOUT ROWID;' close a table too.
  awk -v file="$f" -v q="'" -v scope="$scope_regex" -v names="$scope" '
    tolower($0) ~ /create[ \t]+table/ {
      in_table = 1; has_tenant = 0; start = NR; allow = (tolower($0) ~ /-- allow:/)
    }
    in_table && tolower($0) ~ ("(^|[^a-z_])" scope "([^a-z_]|$)") { has_tenant = 1 }
    in_table && $0 ~ /^[ \t]*\)[^;]*;/ {
      if (!has_tenant && !allow) {
        printf "%s:%d: table has no scope column (R15: one of %s). Fix: add one, or mark the CREATE TABLE line with %s-- allow: <reason>%s.\n", file, start, names, q, q > "/dev/stderr"
        bad = 1
      }
      in_table = 0
    }
    END { exit bad }
  ' "$f" || fail=1
done

if [ "$fail" -ne 0 ]; then
  exit 1
fi
echo "check-migrations: ${#files[@]} files pass R14 and R15."
