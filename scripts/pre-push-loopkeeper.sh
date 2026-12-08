#!/usr/bin/env bash
# loopkeeper-managed-pre-push
set -euo pipefail

if [[ "${SKIP_LOOPKEEPER_PRE_PUSH:-0}" == "1" ]]; then
  exit 0
fi

ROOT_DIR="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -z "$ROOT_DIR" || ! -f "${ROOT_DIR}/scripts/local-loopkeeper-review.js" ]]; then
  exit 0
fi
LAST_REVIEW="${ROOT_DIR}/output/loopkeeper/last-review.json"

expected_base_for_commit() {
  local sha="$1"
  for candidate in main origin/main "${sha}~1"; do
    if git rev-parse --verify --quiet "$candidate" >/dev/null; then
      local merge_base
      merge_base="$(git merge-base "$candidate" "$sha" 2>/dev/null || true)"
      if [[ -n "$merge_base" && "$merge_base" != "$sha" ]]; then
        printf '%s\t%s\n' "$candidate" "$merge_base"
        return 0
      fi
    fi
  done
  return 1
}

review_passed_for_commit() {
  local sha="$1"
  local tree_sha="$2"
  local expected_base_ref="$3"
  local expected_merge_base="$4"
  [[ -n "$expected_merge_base" && -f "$LAST_REVIEW" ]] && node -e "
    const fs = require('node:fs');
    const rec = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    const allowP2 = process.env.ALLOW_P2_PUSH === '1';
    const ok = rec.headSha === process.argv[2]
      && rec.treeSha === process.argv[3]
      && rec.baseRef === process.argv[4]
      && rec.trustedRevision === process.argv[5]
      && rec.mode === 'committed'
      && rec.valid === true
      && rec.verdict !== 'UNKNOWN'
      && rec.counts && rec.counts.p1 === 0 && (allowP2 || rec.counts.p2 === 0);
    process.exit(ok ? 0 : 1);
  " "$LAST_REVIEW" "$sha" "$tree_sha" "$expected_base_ref" "$expected_merge_base" 2>/dev/null
}

while read -r local_ref local_sha remote_ref remote_sha; do
  [[ -n "${local_ref:-}" ]] || continue
  if [[ "$local_ref" == "refs/heads/main" || "$remote_ref" == "refs/heads/main" ]]; then
    if [[ "${ALLOW_MAIN_PUSH:-0}" != "1" ]]; then
      echo "pre-push: direct pushes to main are blocked; push a feature branch and open a PR (set ALLOW_MAIN_PUSH=1 to override)." >&2
      exit 1
    fi
  fi
  if [[ "$local_sha" =~ ^0+$ ]]; then
    continue
  fi
  TREE_SHA="$(git rev-parse "${local_sha}^{tree}")"
  BASE_INFO="$(expected_base_for_commit "$local_sha" || true)"
  EXPECTED_BASE_REF="${BASE_INFO%%$'\t'*}"
  EXPECTED_MERGE_BASE="${BASE_INFO#*$'\t'}"
  if [[ -n "$EXPECTED_MERGE_BASE" ]] && review_passed_for_commit "$local_sha" "$TREE_SHA" "$EXPECTED_BASE_REF" "$EXPECTED_MERGE_BASE"; then
    echo "pre-push: local Loopkeeper review already passed for ${local_sha:0:7} (base ${EXPECTED_BASE_REF})."
    continue
  fi
  echo "pre-push: running local Loopkeeper review for ${local_sha:0:7}..."
  BASE_ARGS=()
  if [[ -n "$EXPECTED_BASE_REF" ]]; then BASE_ARGS=(--base "$EXPECTED_BASE_REF"); fi
  GATE_FLAG="--fail-on-p2"
  if [[ "${ALLOW_P2_PUSH:-0}" == "1" ]]; then GATE_FLAG="--fail-on-p1"; fi
  npm --prefix "$ROOT_DIR" run review:local -- --committed "${BASE_ARGS[@]}" --head "$local_sha" "$GATE_FLAG"
  if ! review_passed_for_commit "$local_sha" "$TREE_SHA" "$EXPECTED_BASE_REF" "$EXPECTED_MERGE_BASE"; then
    echo "pre-push: local Loopkeeper review did not record a passing result for ${local_sha:0:7} against ${EXPECTED_BASE_REF:-base}." >&2
    exit 1
  fi
done
