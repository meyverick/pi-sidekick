#!/usr/bin/env bash
# Tier 2 Multi-Package Gate (Codebase Submodule root)
# Usage: scripts/check.sh [--quick]
# Delegates to each package's scripts/check.sh, then runs submodule-level
# structural checks. The clean-clone sandbox lives here because `git clone`
# only works at the submodule root, not inside a package dir.
set -euo pipefail

cd "$(dirname "$0")/.."
QUICK="${1:-}"

echo "== packages =="
count=0
for dir in */; do
  pkg="${dir%/}"
  if [ -x "$pkg/scripts/check.sh" ]; then
    echo "-- package: $pkg --"
    (cd "$pkg" && ./scripts/check.sh "$QUICK")
    count=$((count + 1))
  fi
done
[ "$count" -gt 0 ] || {
  echo "FAIL: no packages with scripts/check.sh under modules/"
  exit 1
}
echo "  packages checked: $count"

echo "== submodule structure =="
for dir in */; do
  pkg="${dir%/}"
  if [ -f "$pkg/package.json" ]; then
    [ -f "$pkg/README.md" ] || {
      echo "FAIL: $pkg/ has package.json but no README.md"
      exit 1
    }
  fi
done
echo "  structure: OK"

if [ "$QUICK" = "--quick" ]; then
  echo "fast checks passed; clean-clone sandbox skipped (--quick)"
  exit 0
fi

echo "== clean-clone sandbox =="
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git clone -q . "$tmp/clone"
(
  cd "$tmp/clone"
  [ -f "scripts/check.sh" ] || {
    echo "FAIL: Tier 2 gate missing in clean clone"
    exit 1
  }
  for dir in */; do
    pkg="${dir%/}"
    if [ -f "$pkg/package.json" ]; then
      [ -f "$pkg/README.md" ] || {
        echo "FAIL: $pkg/README.md missing in clean clone"
        exit 1
      }
      node -e "require('./$pkg/package.json').main" >/dev/null || {
        echo "FAIL: $pkg/package.json has no main"
        exit 1
      }
    fi
  done
)
echo "  clean clone: OK"

echo "tier 2 gate: OK"
