#!/bin/bash
# Replacement worker for install-local-build.mjs. install-local-build.mjs wraps
# it in a throwaway app bundle and starts it through LaunchServices, so it is
# a child of launchd rather than of Cindy and survives Cindy quitting. It uses
# absolute system paths only. Arguments are passed by install-local-build.mjs.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
NEW_APP="$1"; TARGET="$2"; EXE="$3"; DELAY="$4"; STATE="$5"; STAGING="$6"; RESUME="${7:-1}"
LOG="$STATE/install.log"; STATUS="$STATE/status.json"; LOCK="$STATE/worker.pid"
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP="$STATE/backups/Cindy-$TS.app"
MAIN_EXE="$TARGET/Contents/MacOS/$EXE"
QUIT_TIMEOUT=60     # seconds Cindy gets to finish its graceful quit
START_TIMEOUT=60    # seconds the new app gets to appear
STAY_UP=10          # seconds the new app must keep running

WARNING=""
APP_NAME="$(basename "$TARGET" .app)"

log() { echo "$(date '+%F %T') $*" >> "$LOG"; }
status() { printf '{"state":"%s","message":"%s","warning":"%s","at":"%s","app":"%s","backup":"%s"}\n' "$1" "$2" "$WARNING" "$(date '+%F %T')" "$TARGET" "$BACKUP" > "$STATUS"; }
# loginwindow asks BTM about the app as soon as the old instance quits. A denial
# means macOS may force quit the new instance later, long after this health check.
# `command` skips the log() function above.
background_denied() {
  command log show --last 3m --style compact --info \
    --predicate 'process == "loginwindow" AND category == "quitsupport" AND eventMessage CONTAINS "BTM said this application is not allowed"' \
    2>/dev/null | grep -Fq "\"$APP_NAME\" BTM said"
}
finish() { rm -f "$LOCK"; rm -rf "$STAGING"; exit "$1"; }
# Reopen Cindy with a clean GUI environment so proxy, agent, or package-manager
# variables from the calling task never leak into the relaunched app process.
clean_open() {
  local env_args=("PATH=/usr/bin:/bin:/usr/sbin:/sbin")
  local key val
  for key in HOME USER LOGNAME SHELL TMPDIR SSH_AUTH_SOCK __CF_USER_TEXT_ENCODING LANG LC_ALL LC_CTYPE; do
    val="${!key-}"
    [ -n "$val" ] && env_args+=("${key}=${val}")
  done
  /usr/bin/env -i "${env_args[@]}" /usr/bin/open "$@"
}
# Cindy was quit by this worker, so the tasks it interrupted (normally the one
# that started this replacement) continue without the startup resume dialog.
# Builds without the flag ignore it.
reopen() {
  if [ "$RESUME" = 1 ]; then clean_open "$TARGET" --args --resume-interrupted-tasks; else clean_open "$TARGET"; fi
}
main_pids() { ps -axo pid=,comm= | awk -v p="$MAIN_EXE" '{ pid=$1; $1=""; sub(/^ +/, ""); if ($0 == p) print pid }'; }
# Poll every 0.5s; argument is a timeout in seconds.
wait_gone() { local i; for ((i = 0; i < $1 * 2; i++)); do [ -z "$(main_pids)" ] && return 0; sleep 0.5; done; return 1; }
wait_up() {
  local i
  for ((i = 0; i < START_TIMEOUT * 2; i++)); do [ -n "$(main_pids)" ] && break; sleep 0.5; done
  [ -n "$(main_pids)" ] || return 1
  for ((i = 0; i < STAY_UP * 2; i++)); do [ -z "$(main_pids)" ] && return 1; sleep 0.5; done
  return 0
}

# A swap must never stop halfway; record stray signals instead of dying.
trap 'log "received SIGHUP, ignored"' HUP
trap 'log "received SIGINT, ignored"' INT
trap 'log "received SIGTERM, ignored"' TERM
trap 'log "worker exit code=$?"' EXIT

echo $$ > "$LOCK"
log "worker start: pid=$$ ppid=$PPID new=$NEW_APP target=$TARGET delay=${DELAY}s resume=$RESUME"
status waiting "等待 ${DELAY} 秒后退出 Cindy"
sleep "$DELAY"

PIDS="$(main_pids)"
if [ -n "$PIDS" ]; then
  log "sending SIGTERM to $PIDS"
  status quitting "正在退出 Cindy"
  kill -TERM $PIDS 2>/dev/null
  if ! wait_gone "$QUIT_TIMEOUT"; then
    log "Cindy did not exit within ${QUIT_TIMEOUT}s; nothing changed"
    status failed "Cindy ${QUIT_TIMEOUT} 秒内没有退出，未做任何替换"
    finish 1
  fi
  log "Cindy exited"
  sleep 1
else
  log "Cindy is not running"
fi

mkdir -p "$STATE/backups"
if [ -e "$TARGET" ]; then
  if ! mv "$TARGET" "$BACKUP"; then
    log "backup move failed; reopening old app"
    status failed "备份旧版失败，未做任何替换"
    reopen; finish 1
  fi
  log "old app moved to $BACKUP"
fi
if ! mv "$NEW_APP" "$TARGET"; then
  log "moving new app failed; restoring backup"
  [ -e "$BACKUP" ] && mv "$BACKUP" "$TARGET"
  status rolled_back "放入新版失败，已恢复旧版"
  reopen; finish 1
fi
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null

log "opening new app"
status starting "正在启动新版"
reopen
if wait_up; then
  log "new app is running"
  status ok "新版已启动"
  if background_denied; then
    WARNING="macOS 未允许 $APP_NAME 在后台运行，它可能在转入非前台约 2 分钟后被系统强杀且不会自动重开；请在系统设置的登录项与扩展里允许它在后台运行"
    log "warning: BTM denied background for $APP_NAME"
    status ok "新版已启动"
  fi
  # Keep the two newest backups.
  ls -1dt "$STATE"/backups/Cindy-*.app 2>/dev/null | tail -n +3 | while IFS= read -r old; do rm -rf "$old"; done
  finish 0
fi

log "new app did not stay up; rolling back"
PIDS="$(main_pids)"; [ -n "$PIDS" ] && { kill -TERM $PIDS 2>/dev/null; wait_gone 30; }
if [ -e "$BACKUP" ]; then
  mv "$TARGET" "$STATE/failed-$TS.app" && mv "$BACKUP" "$TARGET"
  reopen
  status rolled_back "新版没能正常启动，已恢复旧版；失败的新版留在 $STATE/failed-$TS.app"
else
  status failed "新版没能正常启动，且没有可恢复的旧版"
fi
finish 1
