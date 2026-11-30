#!/usr/bin/env bash
# Fake herdr CLI for bridge tests. Dispatches on the subcommand and prints
# canned JSON modeled on the contract pinned in task 1.1 (herdr 0.9.5).
# Environment:
#   FAKE_HERDR_VERSION  version string for --version (default 0.9.5)
#   FAKE_HERDR_ARGS_FILE  when set, appends each argv line for assertions
set -u

if [ -n "${FAKE_HERDR_ARGS_FILE:-}" ]; then
	printf '%s\n' "$*" >> "$FAKE_HERDR_ARGS_FILE"
fi

# Strip the global --session <name> the bridge always passes.
args=()
skip_next=0
for arg in "$@"; do
	if [ "$skip_next" = "1" ]; then
		skip_next=0
		continue
	fi
	if [ "$arg" = "--session" ]; then
		skip_next=1
		continue
	fi
	args+=("$arg")
done

if [ "${args[0]:-}" = "--version" ]; then
	echo "herdr ${FAKE_HERDR_VERSION:-0.9.5}"
	exit 0
fi

case "${args[0]:-} ${args[1]:-}" in
"workspace down")
	# Failure envelopes go to stderr with a nonzero exit, like real herdr.
	cat >&2 <<'JSON'
{"id":"cli:workspace:list","error":{"code":"server_not_running","message":"no herdr server is running"}}
JSON
	exit 1
	;;
"workspace list")
	cat <<'JSON'
{"id":"cli:workspace:list","result":{"type":"workspace_list","workspaces":[{"workspace_id":"w1","label":"ws","focused":true,"tab_count":1,"pane_count":1,"agent_status":"unknown","active_tab_id":"w1:t1"}]}}
JSON
	;;
"workspace create")
	cat <<'JSON'
{"id":"cli:workspace:create","result":{"type":"workspace_created","workspace":{"workspace_id":"w9","label":"new","focused":true,"tab_count":1,"pane_count":1,"agent_status":"unknown","active_tab_id":"w9:t1"}}}
JSON
	;;
"pane list")
	cat <<'JSON'
{"id":"cli:pane:list","result":{"type":"pane_list","panes":[{"pane_id":"w1:p1","cwd":"/private/tmp/ws","foreground_cwd":"/private/tmp/ws","workspace_id":"w1","tab_id":"w1:t1","focused":true,"agent_status":"unknown"}]}}
JSON
	;;
"tab list")
	cat <<'JSON'
{"id":"cli:tab:list","result":{"type":"tab_list","tabs":[{"tab_id":"w1:t1","label":"1","workspace_id":"w1","focused":true,"pane_count":1,"agent_status":"unknown","number":1}]}}
JSON
	;;
"tab focus")
	echo '{"id":"cli:tab:focus","result":{"type":"tab_focused"}}'
	;;
"agent list")
	cat <<'JSON'
{"id":"cli:agent:list","result":{"type":"agent_list","agents":[{"name":"verpi","agent":"pi","agent_status":"working","pane_id":"w1:p1","tab_id":"w1:t1","workspace_id":"w1","cwd":"/private/tmp/ws","foreground_cwd":"/private/tmp/ws","focused":true,"interactive_ready":true,"terminal_title":"pi - ws"}]}}
JSON
	;;
"agent focus")
	echo '{"id":"cli:agent:focus","result":{"type":"agent_focused"}}'
	;;
"workspace fail")
	echo '{"id":"cli:workspace:fail","error":{"code":"no_such_workspace","message":"unknown workspace"}}'
	;;
"workspace badjson")
	echo 'not json at all'
	;;
*)
	echo "{\"id\":\"cli:unknown\",\"error\":{\"code\":\"unknown_command\",\"message\":\"fake-herdr: no canned response for: $*\"}}"
	exit 2
	;;
esac
