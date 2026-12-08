#!/usr/bin/env bash
set -euo pipefail

if [[ "${SKIP_LOOPKEEPER_PRE_PUSH:-0}" == "1" ]]; then
  exit 0
fi

ZERO_SHA="0000000000000000000000000000000000000000"
ROOT_DIR="$(git rev-parse --show-toplevel)"
LAST_REVIEW="${ROOT_DIR}/output/loopkeeper/last-review.json"
NEEDS_REVIEW=0

while read -r local_ref local_sha remote_ref remote_sha; do
  [[ -n "${local_ref:-}" ]] || continue
  [[ "$local_sha" != "$ZERO_SHA" ]] || continue
  if [[ "$local_ref" == "refs/heads/main" || "$remote_ref" == "refs/heads/main" ]]; then
    continue
  fi
  HEAD_SHA="$(git rev-parse HEAD)"
  [[ "$local_sha" == "$HEAD_SHA" ]] || { NEEDS_REVIEW=1; continue; }
  TREE_SHA="$(git rev-parse "${local_sha}^{tree}")"
  if [[ -f "$LAST_REVIEW" ]] && node -e "
    const fs = require('node:fs');
    const rec = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    const ok = rec.headSha === process.argv[2]
      && rec.treeSha === process.argv[3]
      && rec.mode === 'committed'
      && rec.valid === true
      && rec.verdict !== 'UNKNOWN'
      && rec.counts && rec.counts.p1 === 0;
    process.exit(ok ? 0 : 1);
  " "$LAST_REVIEW" "$local_sha" "$TREE_SHA" 2>/dev/null; then
    echo "pre-push: local Loopkeeper review already passed for ${local_sha:0:7}."
  else
    NEEDS_REVIEW=1
  fi
done

if [[ "$NEEDS_REVIEW" -eq 1 ]]; then
  echo "pre-push: running local Loopkeeper review (npm run review:local -- --committed --fail-on-p1)..."
  npm --prefix "$ROOT_DIR" run review:local -- --committed --fail-on-p1
fi
