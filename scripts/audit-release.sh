#!/bin/sh
# audit-release.sh — is a published release page consistent with itself?
#
#   sh scripts/audit-release.sh v1.0.6
#   sh scripts/audit-release.sh owner/name v1.0.6
#
# Why this exists: every other check here starts from an archive somebody built, and a stranger has no
# archive. This one starts from the release page — two reads, the asset list GitHub reports and the
# SHA256SUMS.txt the release publishes — and compares them per tag. No build, no 180 MB download, no
# write to anything: it is the check that can run from somewhere else, on some other day, from a phone.
#
# Deliberately not part of the gate. verify-release.sh is a release-time check and stays one; this
# answers a different question, later: does the release page still agree with itself. It is not called
# from dist.sh and takes no archive.
#
# WHAT IT PROVES: every archive the page serves carries the digest its own SHA256SUMS.txt gives it, and
# neither side names a file the other does not. A contradiction is a digest that differs, an archive the
# sums do not describe, or a sums line for a file the page does not serve.
#
# WHAT IT CANNOT PROVE — read this before quoting a green. It catches a page that contradicts itself,
# not a page where the asset and its sums are wrong together: regenerate SHA256SUMS.txt from a bad upload
# and the page is coherent, wrong, and passes here. A green means the page is consistent, never that the
# upload was the intended bytes. Only the local gate on the built archive says that.
#
# Exits 0 when every archive is described and agrees, 1 on any contradiction, 2 when something could not
# be read — no curl, no bun, no network, an asset with no digest on GitHub. An unreadable answer is never
# a pass. `--self-test` feeds the same comparison a doctored pair, because a check that cannot fail is
# not a check.

set -u

SUMS_ASSET=SHA256SUMS.txt
MAX_TIME=30
TAG=""
REPO=""
SELF_TEST=0

usage() {
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --self-test   do not touch the network: run the same comparison over fixed fixtures — a page that
                agrees, one digest flipped, an archive with no sums line, an asset with no digest, and
                the sums file among the assets — and require the expected exit from each
  -h, --help    this text

Needs curl and bun. Reads the public API without a token; set GITHUB_TOKEN to raise the rate limit.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --self-test) SELF_TEST=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "audit-release: unknown option $1" >&2; usage >&2; exit 2 ;;
    *) if [ -z "$TAG" ]; then TAG=$1; else REPO=$TAG; TAG=$1; fi; shift ;;
  esac
done

if [ "$SELF_TEST" != 1 ] && [ -z "$TAG" ]; then
  usage >&2
  exit 2
fi

# One tag argument means this repo. `git -C <path>` resolves a relative path against that path, so the
# remote is parsed from config rather than from a path that was already used to get here.
default_repo() {
  url=$(git config --get remote.origin.url 2>/dev/null || true)
  case "$url" in
    "") ;;
    *github.com[:/]*) url=${url##*github.com}; url=${url#[:/]}; url=${url#/}; echo "${url%.git}" ;;
  esac
}
if [ "$SELF_TEST" != 1 ]; then
  if [ -z "$REPO" ]; then
    REPO=$(default_repo)
  fi
  if [ -z "$REPO" ]; then
    echo "audit-release: no repository given, and this checkout has no GitHub origin to take one from" >&2
    exit 2
  fi
  case "$REPO" in
    */*) ;;
    *) echo "audit-release: '$REPO' is not owner/name" >&2; exit 2 ;;
  esac
fi

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t rpaudit)
trap 'rm -rf "$TMP"' EXIT INT TERM

# ---- the two reads ---------------------------------------------------------------------------------
#
# The asset list comes from the API because that is where GitHub computes a digest per asset. The sums
# file comes from the release download URL because it is a file, not a field, and fetching it is 214
# bytes rather than an API parse.

read_served() { # owner/name tag -> "asset<TAB>digest" lines; 0 read, 1 could not
  command -v curl > /dev/null 2>&1 && command -v bun > /dev/null 2>&1 || return 1
  curl -sS --max-time "$MAX_TIME" ${GITHUB_TOKEN:+-H "authorization: Bearer $GITHUB_TOKEN"} \
    -H 'accept: application/vnd.github+json' \
    "https://api.github.com/repos/$1/releases/tags/$2" \
  | bun -e '(async () => {
      const text = await new Response(Bun.stdin.stream()).text();
      let j;
      try { j = JSON.parse(text); } catch { console.log("!\tunreadable answer"); return; }
      if (!Array.isArray(j.assets)) { console.log("!\t" + (j.message || "no asset list")); return; }
      if (j.assets.length === 0) { console.log("!\tno assets"); return; }
      for (const a of j.assets) console.log(a.name + "\t" + (a.digest || "-"));
    })()' > "$TMP/served" 2>/dev/null
  [ -s "$TMP/served" ]
}

read_sums() { # owner/name tag -> "digest<TAB>asset" lines; 0 read, 1 could not
  command -v curl > /dev/null 2>&1 || return 1
  curl -sSfL --max-time "$MAX_TIME" \
    "https://github.com/$1/releases/download/$2/$SUMS_ASSET" 2>/dev/null \
  | awk '
      {
        digest = $1; name = $2
        sub(/\r$/, "", name)
        if (length(digest) == 64 && digest ~ /^[0-9a-f]+$/ && name != "") print digest "\t" name
      }' > "$TMP/sums"
  [ -s "$TMP/sums" ]
}

# ---- the comparison --------------------------------------------------------------------------------
#
# Takes files rather than the network, so --self-test can hand it a pair it knows the answer to and so
# the same code path is the one that runs in both cases.

report() { # served-file sums-file label
  served=$1
  sumsf=$2
  label=$3
  contradictions=0
  unverified=0
  compared=0

  # The sums side is normalised here rather than by whoever filled the file: read_sums gets it from the
  # network and --self-test from a fixture, and a fixture that skipped this turned every name into a
  # contradiction the first time this ran. One place decides: drops the `*` that means "binary" and the
  # `./` that sha256sum writes, so `sha256sum -c SHA256SUMS.txt` in a download folder is what is modelled.
  awk -F'\t' '{
      n = $2
      sub(/^\*/, "", n); sub(/^\.\//, "", n)
      print $1 "\t" n
    }' "$sumsf" > "$TMP/sums.norm"
  sumsf=$TMP/sums.norm

  while IFS='	' read -r name digest; do
    [ -n "$name" ] || continue
    # The list is not a member of itself: a sums file cannot carry its own digest, so it is neither
    # compared nor a contradiction. Named explicitly, because the first run against a real tag called it
    # a contradiction on all three releases.
    if [ "$name" = "$SUMS_ASSET" ]; then
      echo "  not checked    $SUMS_ASSET — the list the rest is checked against, not one of its entries"
      continue
    fi
    want=$(awk -F'\t' -v n="$name" '$2 == n { print $1; exit }' "$sumsf")
    case "$digest" in
      -)
        echo "  unverified  $name — GitHub reports no digest for it, so nothing can be compared"
        unverified=$((unverified + 1))
        continue
        ;;
    esac
    served_hex=${digest#sha256:}
    case "$digest" in
      sha256:*) ;;
      *) echo "  unverified  $name — GitHub's digest is not sha256 ($digest), so it cannot be compared"
         unverified=$((unverified + 1))
         continue ;;
    esac
    if [ -z "$want" ]; then
      echo "  CONTRADICTION  $name"
      echo "                 GitHub serves sha256:$served_hex"
      echo "                 $SUMS_ASSET does not describe it — a downloader cannot check this file"
      contradictions=$((contradictions + 1))
      continue
    fi
    if [ "$want" = "$served_hex" ]; then
      echo "  ok             $name  $(printf '%s' "$served_hex" | cut -c1-16)…  sums and page agree"
      compared=$((compared + 1))
      continue
    fi
    echo "  CONTRADICTION  $name"
    echo "                 $SUMS_ASSET says sha256:$want"
    echo "                 GitHub serves    sha256:$served_hex"
    contradictions=$((contradictions + 1))
  done < "$served"

  # The other direction: a sums line whose file the page does not serve. Same failure seen from the
  # downloader's side — they run sha256sum -c and get "no such file".
  while IFS='	' read -r want name; do
    [ -n "$name" ] || continue
    case "$name" in "$SUMS_ASSET") continue ;; esac
    if ! awk -F'\t' -v n="$name" '$1 == n { found = 1 } END { exit !found }' "$served"; then
      echo "  CONTRADICTION  $name"
      echo "                 $SUMS_ASSET names it"
      echo "                 the release does not serve it — sha256sum -c fails for every downloader"
      contradictions=$((contradictions + 1))
    fi
  done < "$sumsf"

  if [ "$unverified" -gt 0 ] || [ "$contradictions" -gt 0 ]; then
    echo "== $label: $compared compared, $contradictions contradiction(s), $unverified unverifiable"
  else
    echo "== $label: $compared archive(s) described and agreeing, 0 contradictions"
  fi
  if [ "$contradictions" -gt 0 ]; then
    return 1
  fi
  if [ "$unverified" -gt 0 ]; then
    return 2
  fi
  return 0
}

# ---- the self-test ---------------------------------------------------------------------------------
#
# A page that agrees and the same page with one digest flipped. The flip must be caught, or this script
# is decoration. Written out as fixtures rather than mocked so the parse path is the one under test.

if [ "$SELF_TEST" = 1 ]; then
  good=1111111111111111111111111111111111111111111111111111111111111111
  other=2222222222222222222222222222222222222222222222222222222222222222
  printf 'demo-1.0.0-linux-x64.tar.gz\tsha256:%s\ndemo-1.0.0-windows-x64.tar.gz\tsha256:%s\n' \
    "$good" "$other" > "$TMP/agree.served"
  printf '%s\t./demo-1.0.0-linux-x64.tar.gz\n%s\t./demo-1.0.0-windows-x64.tar.gz\n' \
    "$good" "$other" > "$TMP/agree.sums"
  # Both assets described and only one digest changed. The first version of this fixture listed one
  # file with the wrong digest, which left a second contradiction in the pair — the missing line — so a
  # comparison that could not tell two digests apart still exited 1 and this fixture passed over it.
  # One defect at a time, or the fixture proves the wrong thing.
  printf '%s\t./demo-1.0.0-linux-x64.tar.gz\n%s\t./demo-1.0.0-windows-x64.tar.gz\n' \
    "$good" "$good" > "$TMP/flipped.sums"
  printf 'demo-1.0.0-linux-x64.tar.gz\tsha256:%s\nextra-1.0.0-linux-x64.tar.gz\tsha256:%s\n' \
    "$good" "$other" > "$TMP/unlisted.served"
  printf 'demo-1.0.0-linux-x64.tar.gz\t-\n' > "$TMP/nodigest.served"
  printf '%s\t./demo-1.0.0-linux-x64.tar.gz\n' "$good" > "$TMP/nodigest.sums"
  printf 'demo-1.0.0-linux-x64.tar.gz\tsha256:%s\ndemo-1.0.0-windows-x64.tar.gz\tsha256:%s\nSHA256SUMS.txt\tsha256:%s\n' \
    "$good" "$other" "$good" > "$TMP/withlist.served"

  failures=0
  checks=0
  expect_exit() { # wanted actual label
    checks=$((checks + 1))
    if [ "$1" = "$2" ]; then
      printf '  ok      %s (exit %s)\n' "$3" "$2"
    else
      printf '  FAIL    %s: wanted exit %s, got %s\n' "$3" "$1" "$2"
      failures=$((failures + 1))
    fi
  }

  report "$TMP/agree.served" "$TMP/agree.sums" "fixture: a page that agrees" > "$TMP/out"
  expect_exit 0 $? "a page that agrees exits 0"
  grep -q '  CONTRADICTION' "$TMP/out" && { echo "  FAIL    a coherent page reported a contradiction"; failures=$((failures + 1)); }

  report "$TMP/agree.served" "$TMP/flipped.sums" "fixture: one digest flipped" > "$TMP/out"
  expect_exit 1 $? "one flipped digest exits 1"
  grep -q "says sha256:$good" "$TMP/out" && grep -q "serves    sha256:$other" "$TMP/out" \
    || { echo "  FAIL    the flipped digest was not reported with both digests"; failures=$((failures + 1)); }

  report "$TMP/unlisted.served" "$TMP/agree.sums" "fixture: an asset the sums do not describe" > "$TMP/out"
  expect_exit 1 $? "an archive with no sums line exits 1"

  report "$TMP/nodigest.served" "$TMP/nodigest.sums" "fixture: an asset with no digest" > "$TMP/out"
  expect_exit 2 $? "an asset GitHub cannot describe exits 2, never 0"

  # The list is served as an asset too and cannot describe itself. Found by the first run against a real
  # tag, which called SHA256SUMS.txt a contradiction on all three releases.
  report "$TMP/withlist.served" "$TMP/agree.sums" "fixture: the sums file among the assets" > "$TMP/out"
  expect_exit 0 $? "the list among the assets is not a contradiction"

  if [ "$failures" -gt 0 ]; then
    echo "== self-test: $failures of $checks failed"
    exit 1
  fi
  echo "== self-test: $checks passed, and the comparison can fail"
  exit 0
fi

# ---- the audit -------------------------------------------------------------------------------------

echo "== $REPO $TAG"
if ! read_served "$REPO" "$TAG"; then
  echo "audit-release: cannot read the asset list for $REPO $TAG from here" >&2
  echo "               (needs curl and bun, and an answer from api.github.com)" >&2
  exit 2
fi
# GitHub's own words, before anything else is read. A tag that does not exist used to surface as "cannot
# read SHA256SUMS.txt … (a release without one cannot be checked this way)": read_served was satisfied by
# its own error line, read_sums failed for the same reason, and this sentence was never reached. Right
# answer, wrong reason — which is the kind of wrong reason that gets chased for an hour.
if grep -q '^!' "$TMP/served"; then
  echo "audit-release: GitHub would not answer for $REPO $TAG: $(grep -m1 '^!' "$TMP/served" | cut -f2)" >&2
  exit 2
fi
if ! read_sums "$REPO" "$TAG"; then
  echo "audit-release: cannot read $SUMS_ASSET for $REPO $TAG" >&2
  echo "               (a release without one cannot be checked this way)" >&2
  exit 2
fi
report "$TMP/served" "$TMP/sums" "$REPO $TAG"
