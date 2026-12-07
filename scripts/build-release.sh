#!/usr/bin/env bash
# Builds a release archive for deploy/ansible: compiled API and worker with production
# dependencies only, the web build, and the SQL migrations. No native modules are used, so the
# archive runs on any x86_64 Linux with Node 22; build it in CI or on a build machine, never on
# the production server.
#
#   scripts/build-release.sh [version]     -> dist-release/erp-<version>.tar.gz (+ .sha256)
set -euo pipefail

cd "$(dirname "$0")/.."
VERSION="${1:-$(git describe --tags --always --dirty)}"
if [[ ! "$VERSION" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "Version may contain only letters, digits, dot, dash and underscore: $VERSION" >&2
  exit 2
fi
OUT="dist-release/erp-$VERSION"
rm -rf "$OUT" "$OUT.tar.gz" "$OUT.tar.gz.sha256"
mkdir -p "$OUT"

pnpm install --frozen-lockfile
pnpm build

# A self-contained copy of the API package with production dependencies; @erp/domain is copied in.
pnpm --filter @erp/api deploy --prod --legacy "$OUT/api"
# pnpm leaves a link back to the workspace package itself; it is not needed and points outside the release.
find "$OUT/api/node_modules" -type l -lname '../../../../../../*' -delete
# Fail if any other link escapes the release directory.
if find "$OUT" -type l -exec sh -c 'case "$(realpath -m "$1")" in "$(realpath -m "$2")"/*) exit 1;; esac' _ {} "$OUT" \; -print | grep -q .; then
  echo "A symlink in the release points outside it" >&2
  exit 1
fi
cp -r apps/web/dist "$OUT/web"
echo "$VERSION" > "$OUT/VERSION"
git rev-parse HEAD > "$OUT/COMMIT" 2>/dev/null || true

tar -C dist-release -czf "$OUT.tar.gz" "erp-$VERSION"
(cd dist-release && sha256sum "erp-$VERSION.tar.gz" > "erp-$VERSION.tar.gz.sha256")
rm -rf "$OUT"
echo "Built dist-release/erp-$VERSION.tar.gz"
