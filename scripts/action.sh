#!/usr/bin/env bash
# What action.yml runs. Kept in a file so that tests/action.test.ts can run it too.
# Reads FILES, INCLUDE, FAIL_ON, VERSION, ONLY_CHANGED, ANNOTATIONS, UPLOAD_SARIF and BASE.
set -u -f # -f: vaultlint expands patterns itself, "**" included
args=(--fail-on "${FAIL_ON:-high}")
for p in ${INCLUDE:-}; do args+=(--include "$p"); done

if [ "${ONLY_CHANGED:-false}" = true ] && [ -n "${BASE:-}" ]; then
  # actions/checkout fetches one commit. The other side of the comparison is fetched here.
  git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch --quiet --no-tags --depth=1 origin "$BASE" || exit 2
  args+=(--changed-since "$BASE")
fi
if [ "${ANNOTATIONS:-auto}" = true ] || { [ "${ANNOTATIONS:-auto}" = auto ] && [ "${UPLOAD_SARIF:-true}" != true ]; }; then
  args+=(--format github)
fi

# A version from npm, a package file, or (in the tests) a built command.
case "${VERSION:-1}" in
  *.tgz) package=$VERSION ;;
  *) package="vaultlint-fhe@${VERSION:-1}" ;;
esac
run=(npx --yes --package "$package" vaultlint)
[ -n "${VAULTLINT_CLI:-}" ] && run=(node "$VAULTLINT_CLI")

# One run writes every report: text to the log, SARIF, HTML and a Markdown job summary.
# shellcheck disable=SC2086 # FILES is several words on purpose
"${run[@]}" audit ${FILES:-} "${args[@]}" \
  --sarif vaultlint.sarif --html vaultlint.html --markdown vaultlint.md
code=$?

[ -f vaultlint.md ] && cat vaultlint.md >>"$GITHUB_STEP_SUMMARY"
{
  echo "sarif=vaultlint.sarif"
  echo "html=vaultlint.html"
  echo "code=$code"
} >>"$GITHUB_OUTPUT"
case $code in
  0) ;;
  1) echo "::error::vaultlint found something at or above \"${FAIL_ON:-high}\"." ;;
  *) echo "::error::vaultlint could not check everything. The log above says what is missing." ;;
esac
# The step itself passes, so that the reports are uploaded. action.yml fails the job afterwards.
exit 0
