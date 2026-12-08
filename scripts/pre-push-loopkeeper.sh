#!/usr/bin/env bash
# loopkeeper-managed-pre-push
set -euo pipefail

if [[ "${SKIP_LOOPKEEPER_PRE_PUSH:-0}" == "1" ]]; then
  exit 0
fi

ZERO_SHA="0000000000000000000000000000000000000000"
ROOT_DIR="$(git rev-parse --show-toplevel)"
LAST_REVIEW="${ROOT_DIR}/output/loopkeeper/last-review.json"

review_passed_for_commit() {
  local sha="$1"
  local tree_sha="$2"
  [[ -f "$LAST_REVIEW" ]] && node -e "
    const fs = require('node:fs');
    const rec = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    const ok = rec.headSha === process.argv[2]
      && rec.treeSha === process.argv[3]
      && rec.mode === 'committed'
      && rec.valid === true
      && rec.verdict !== 'UNKNOWN'
      && rec.counts && rec.counts.p1 === 0;
    process.exit(ok ? 0 : 1);
  " "$LAST_REVIEW" "$sha" "$tree_sha" 2>/dev/null
}

while read -r local_ref local_sha remote_ref remote_sha; do
  [[ -n "${local_ref:-}" ]] || continue
  [[ "$local_sha" != "$ZERO_SHA" ]] || continue
  if [[ "$local_ref" == "refs/heads/main" || "$remote_ref" == "refs/heads/main" ]]; then
    continue
  fi
  TREE_SHA="$(git rev-parse "${local_sha}^{tree}")"
  if review_passed_for_commit "$local_sha" "$TREE_SHA"; then
    echo "pre-push: local Loopkeeper review already passed for ${local_sha:0:7}."
    continue
  fi
  echo "pre-push: running local Loopkeeper review for ${local_sha:0:7}..."
  npm --prefix "$ROOT_DIR" run review:local -- --committed --head "$local_sha" --fail-on-p1
  if ! review_passed_for_commit "$local_sha" "$TREE_SHA"; then
    echo "pre-push: local Loopkeeper review did not record a passing result for ${local_sha:0:7}." >&2
    exit 1
  fi
done
