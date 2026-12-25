#!/usr/bin/env bash
# Consistent PostgreSQL logical backup for the isolated evaluation VM.
# Run only on the intended VM/project. No service interruption or deletion.
set -euo pipefail
umask 077

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
backup_dir="${BACKUP_DIR:-$HOME/tomato-backups}"
project="${COMPOSE_PROJECT_NAME:-tomato-eval}"
env_file="${EVAL_ENV_FILE-$repo/.env.azure}"

mkdir -p -m 700 -- "$backup_dir"
backup_dir="$(cd -- "$backup_dir" && pwd -P)"
if [[ "$backup_dir" == "$repo" || "$backup_dir" == "$repo/"* ]]; then
  printf '%s\n' "Choose a private backup directory outside the repository." >&2
  exit 1
fi
if [[ "$(stat -c '%a' -- "$backup_dir")" != "700" || ! -O "$backup_dir" ]]; then
  printf '%s\n' "Backup directory must be owned by the caller and have mode 700." >&2
  exit 1
fi

compose=(docker compose -f "$repo/compose.azure.yaml" -p "$project")
if [[ -n "$env_file" ]]; then
  [[ -f "$env_file" ]] || { printf '%s\n' "Private Compose environment file not found." >&2; exit 1; }
  compose+=(--env-file "$env_file")
fi

temporary="$(mktemp "$backup_dir/.tomato-XXXXXXXX")"
trap 'rm -f -- "$temporary"' EXIT
"${compose[@]}" exec -T postgres pg_dump -U tomato -d tomato --format=custom --no-owner --no-acl > "$temporary"
[[ -s "$temporary" ]]
# Check archive readability before publishing the final backup filename.
"${compose[@]}" exec -T postgres pg_restore --list < "$temporary" > /dev/null
final="$backup_dir/tomato-$(date -u +%Y%m%dT%H%M%SZ)-${temporary##*.tomato-}.dump"
mv -- "$temporary" "$final"
trap - EXIT
printf '%s\n' "$final"
