#!/usr/bin/env bash
# Pi cocoon package gate (runs inside modules/pi-vscode/)
# Usage: scripts/check.sh [--quick]
set -euo pipefail

cd "$(dirname "$0")/.."
QUICK="${1:-}"

# Slot 1: Type checking
echo "== 1/6 typecheck =="
npx tsc -p . --noEmit
echo "  typecheck: OK"

# Slot 2: Unit tests (compiled output, no test framework dependency)
echo "== 2/6 unit tests =="
npm run compile >/dev/null
node --test test/
echo "  tests: OK"

# Slot 3: Build
echo "== 3/6 build =="
npx tsc -p .
test -f dist/extension.js
echo "  build: OK"

# Slot 4: Compile-time asset tracking
echo "== 4/6 compile-time inputs are tracked =="
untracked_leaks="$(git ls-files --others --exclude-standard | grep -iE '(^|/)(\.env|\.env\..*|.*\.pem|.*\.key|.*\.p12|id_rsa.*)$' || true)"
if [ -n "$untracked_leaks" ]; then
  echo "$untracked_leaks" | sed 's/^/  X sensitive untracked: /'
  echo "FAIL: sensitive untracked files found"
  exit 1
fi
echo "  asset tracking: OK"

# --- Fast Loop Exit Boundary ---
if [ "$QUICK" = "--quick" ]; then
  echo "fast checks passed; manifest and smoke tests skipped (--quick)"
  exit 0
fi

# Slot 5: Package manifest integrity (Tier 2 owns the clean-clone sandbox:
# `git clone` only works at the submodule root, not inside a package dir)
echo "== 5/6 manifest integrity =="
[ -f "README.md" ] || { echo "FAIL: README.md missing"; exit 1; }
[ -f "package.json" ] || { echo "FAIL: package.json missing"; exit 1; }
node -e "require('./package.json').main" >/dev/null || {
  echo "FAIL: package.json has no main"
  exit 1
}
head -n 1 README.md | grep -q '^> \*Architected and directed by Human Intelligence' || {
  echo "FAIL: README.md line 1 must be the workspace epigraph"
  exit 1
}
echo "manifest: OK"

# Slot 6: Smoke / runtime test
echo "== 6/6 smoke / runtime test =="
node --check dist/extension.js
test -f dist/pi/sessions.js
echo "smoke test: OK"

echo "lane: OK"
