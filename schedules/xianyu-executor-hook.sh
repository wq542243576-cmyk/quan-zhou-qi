#!/usr/bin/env bash
# Wake the executor agent only when the space has a fresh queued Xianyu
# search request (settings.xianyu_search_state.status = "pending").
source "$HOME/hooks/runtime/hatch_hook_runtime.sh"

DB="$HOME/workspace/ts-spaces/quan-zhou-qi-zhang-kong-tai/app.db"
[ -f "$DB" ] || silent "no-db"
VALUE=$(sqlite3 -readonly "file:$DB?mode=ro" "SELECT value FROM settings WHERE key='xianyu_search_state';" 2>/dev/null) || silent "db-read-failed"
[ -n "$VALUE" ] || silent "no-state"
PARSED=$(python3 -c 'import json,sys,datetime
try:
    d=json.loads(sys.argv[1])
except Exception:
    sys.exit(0)
status=d.get("status","")
started=d.get("startedAt") or ""
if status!="pending" or not started:
    sys.exit(0)
try:
    t=datetime.datetime.fromisoformat(started.replace("Z","+00:00"))
except Exception:
    sys.exit(0)
age=(datetime.datetime.now(datetime.timezone.utc)-t).total_seconds()
if age>1800:
    sys.exit(0)
print(started)' "$VALUE" 2>/dev/null)
[ -n "$PARSED" ] || silent "no-pending"
LAST=$(hook_state_get | jq -r '.last_started_at // ""' 2>/dev/null)
[ "$LAST" = "$PARSED" ] && silent "already-woken"
hook_state_set "$(jq -cn --arg s "$PARSED" '{last_started_at:$s}')"
wake "xianyu-search-pending" "$(jq -cn --arg s "$PARSED" '{startedAt:$s}')"
