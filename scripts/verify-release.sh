#!/bin/sh
# verify-release.sh — everything that has to be true of a published archive, in one pass.
#
#   sh scripts/verify-release.sh out/dist/*.tar.gz
#   sh scripts/verify-release.sh --run --allow-emails packaging/release-emails.txt out/dist/*.tar.gz
#
# Why this exists: the v1.0.0 pair was checked four separate ways by hand, twice in one day, and
# every one of those checks walked the whole 182 MB bundle again. Decompression is the cost, not
# the thinking. This reads an archive twice — once for the member headers, once to unpack — and
# runs every content check over that one unpacked tree.
#
# What it proves, per archive:
#   * the digest matches the SHA256SUMS.txt beside it (not a substitute for a signature: the sums
#     sit next to the thing they describe, so they catch a corrupt download, not a rewritten release)
#   * the gzip header carries no build time and no original filename
#   * every member header names uid/gid 0/0 and every member carries the same mtime — that header
#     is the one surface a tree cannot clean, and it freezes on download
#   * the layout a runtime needs is there and executable, and the text inside is the text the
#     commit has: version substituted, no @VERSION@ left, README and LICENSE present, and every
#     archive name the README itself quotes is this archive's version
#   * no identity shape ships: a Windows home path, a macOS home path, a Unix /home/x, an npub, an
#     email address that is not on the allowlist, or any literal term in the terms file
#
# Two rules the output follows, both learned the hard way:
#   1. A matched string is never printed — only the file it is in. A tool that echoes what it found
#      writes the finding into a transcript, which is the thing being avoided. `--emit-allowlist`
#      writes matches to a file for a one-time review instead.
#   2. A check that cannot fail is not a check. Run it against a known-bad archive before trusting
#      a green run.
#
# Anything under vendor/amy/ is reported but not failed, and nothing else is exempt: that tree is the
# pinned upstream artifact (sha256 in packaging/amy-pin.txt), and its trust story is the pin, not this
# sweep. It carries Java package paths that look like Unix home directories (`.../commons/home/dal/`)
# and vendor licence addresses. Hits there are counted and printed as third-party, never silently.
#
# Optional, and the only check that looks outward: --published OWNER/NAME:TAG compares each archive
# with the asset GitHub actually serves for that tag, by digest. Every other check proves the file on
# disk is sound; this one proves the right file was uploaded, which is the failure the v1.0.0 repair
# was about. It needs curl and bun, and an unreadable digest is a skip, never a pass.
#
# Not covered: whether a rebuild reproduces these bytes. That needs `tar --mtime` in dist.sh, which is
# why the single-mtime line says `measure` and not `ok` — every build has exactly one mtime, so
# nothing can fail it, and a green run must not imply a reproducibility it has not got.

set -u

SELF=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# A shell handed a native path echoes one back: `bun run dist` on Windows reaches this file as
# C:\...\scripts, so SELF came out with backslashes. The shell's own -f test accepts that path, and awk
# opens a native path fine as a file argument — it was the transport that broke it. Those two paths
# reached awk through `-v`, and awk runs a `-v` value through escape processing: C:\Users\... arrives
# as C:Users..., so `getline < allowf` opens something that is not there, returns nothing, and reports
# no error. Both files read as empty and the sweep failed every address it found on a pair of sound
# archives. Same family as the `sha256sum` path escaping fixed in 1.0.5. SELF is normalised once here
# so everything downstream sees a POSIX path; the paths that reach awk go through the environment
# instead (see the sweep), because normalising SELF cannot reach a `--terms` or `--allow-emails` that
# a caller typed as a native path — which is what a Windows reader of the usage line would type.
case "$SELF" in
  *\\*) SELF=$(printf '%s' "$SELF" | sed 's|[\\]|/|g') ;;
esac
SUMS=""
TERMS=""
ALLOW=""
EMIT=""
EXPECT_VERSION=""
PUBLISHED=""
RUN=0
VERBOSE=0
ARCHIVES=""

usage() {
  sed -n '2,10p' "$SELF/verify-release.sh" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --sums FILE           checksum file to verify against (default: SHA256SUMS.txt beside the archive)
  --terms FILE          literal terms that must not appear, one per line (default:
                        scripts/release-terms.local.txt if it exists — gitignored, never committed)
  --allow-emails FILE   addresses allowed to ship, one per line (see --emit-allowlist)
  --emit-allowlist FILE write the distinct addresses found to FILE, then exit. Regenerating the
                        allowlist must always be a reviewed diff, never a refresh: a refresh turns
                        whatever happens to ship into whatever is allowed.
  --expect-version V    override the version read from the archive name
  --published R:TAG     also compare each archive with the asset GitHub serves for release TAG
                        in repo R (OWNER/NAME:TAG). Needs curl and bun; skips, never guesses, when
                        the API cannot be read or the asset carries no digest.
  --run                 unpack and actually start the binary, host platform only
  -v                    print the member-count and size lines too
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --sums) SUMS=$2; shift 2 ;;
    --terms) TERMS=$2; shift 2 ;;
    --allow-emails) ALLOW=$2; shift 2 ;;
    --emit-allowlist) EMIT=$2; shift 2 ;;
    --expect-version) EXPECT_VERSION=$2; shift 2 ;;
    --published) PUBLISHED=$2; shift 2 ;;
    --run) RUN=1; shift ;;
    -v|--verbose) VERBOSE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "verify-release: unknown option $1" >&2; usage >&2; exit 2 ;;
    *) ARCHIVES="$ARCHIVES
$1"; shift ;;
  esac
done

if [ -z "$ARCHIVES" ]; then
  usage >&2
  exit 2
fi
if [ -z "$TERMS" ] && [ -f "$SELF/release-terms.local.txt" ]; then
  TERMS="$SELF/release-terms.local.txt"
fi
if [ -z "$ALLOW" ] && [ -f "$SELF/release-emails-allow.txt" ]; then
  ALLOW="$SELF/release-emails-allow.txt"
fi

CHECKS=0
FAILS=0
MEASURES=0
pass() { CHECKS=$((CHECKS + 1)); printf '  ok      %s\n' "$*"; }
# Not a check: nothing a build can get wrong. Counted apart, so a green run never implies one.
measure() { MEASURES=$((MEASURES + 1)); printf '  measure %s\n' "$*"; }
skip() { CHECKS=$((CHECKS + 1)); printf '  skip    %s\n' "$*"; }
note() { printf '  info    %s\n' "$*"; }
bad()  { CHECKS=$((CHECKS + 1)); FAILS=$((FAILS + 1)); printf '  FAIL    %s\n' "$*"; }

TMPROOT=$(mktemp -d 2>/dev/null || mktemp -d -t rpverify)
cleanup() { [ -n "${TMPROOT:-}" ] && rm -rf "$TMPROOT"; }
trap cleanup EXIT INT TERM

# The sweep pattern: every shape that points at a person or a machine, in one expression.
# The email form requires two characters of local part and forbids a trailing dot, which keeps the
# minified-JS noise out (`promise.@resolve.bind`) while still catching every real address. A false
# positive costs a look; a missed address costs a release.
EMAIL_RE='[A-Za-z0-9][A-Za-z0-9._%+-]*[A-Za-z0-9]@[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}'
SHAPES="$EMAIL_RE|C:[\\/]+Users[\\/]+[A-Za-z0-9._-]+|/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+|npub1[023456789acdefghjklmnpqrstuvwxyz]{20,}"

# Literal terms, escaped for ERE. A term is the caller's own list, kept out of the repo because a
# plaintext blocklist of the names being avoided is itself the leak.
term_pattern() {
  [ -f "$TERMS" ] || return 0
  sed -e 's/[][\\/.^$*+?(){}|]/\\&/g' "$TERMS" \
    | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' \
    | paste -sd'|' -
}

# Distinct addresses the archive ships outside the pinned vendor tree, for a one-time review.
# Written to a file, never printed.
emit_allowlist() {
  tree=$1; out=$2
  {
    echo "# Addresses permitted to appear in a published archive."
    echo "#"
    echo "# Read by verify-release.sh --allow-emails (this file is the default). Anything not listed"
    echo "# here and not inside vendor/amy/ fails the sweep, so a new address in a release is a review,"
    echo "# not a surprise. Generated once by --emit-allowlist, then trimmed by hand."
    grep -a -o -Z -i -r -E -e "$EMAIL_RE" "$tree" 2>/dev/null \
      | tr '\0' '\t' \
      | TREE="$tree/" awk -F'\t' '{
          f = $1; p = ENVIRON["TREE"]
          if (index(f, p) == 1) f = substr(f, length(p) + 1)
          if (f ~ /^vendor\/amy\//) next
          print tolower($2)
        }' \
      | sort -u
  } > "$out"
  echo "wrote $(grep -c -v '^#' "$out") address(es) to $out"
}

mode_of() { # modes-file member
  awk -F'\t' -v n="$2" '$2 == n { print $1; exit }' "$1"
}

# What GitHub actually serves for a release tag, compared with the file on disk. Every other check
# proves the archive is sound; this is the only one that proves the right file was uploaded, which is
# what the v1.0.0 repair was about. The API returns a digest per asset, so it costs one small request
# instead of a 180 MB download. A digest that cannot be read is a skip, never a pass.
published_assets() {
  cache=$TMPROOT/published.txt
  [ -s "$cache" ] && return 0
  command -v curl > /dev/null 2>&1 && command -v bun > /dev/null 2>&1 || return 2
  repo=${PUBLISHED%%:*}
  tag=${PUBLISHED#*:}
  curl -sS --max-time 30 -H 'accept: application/vnd.github+json' \
    "https://api.github.com/repos/$repo/releases/tags/$tag" \
  | bun -e '(async () => {
      const t = await new Response(Bun.stdin.stream()).text();
      let j;
      try { j = JSON.parse(t); } catch { console.log("!unreadable"); return; }
      if (!Array.isArray(j.assets)) { console.log("!api " + (j.message || "no assets")); return; }
      for (const a of j.assets) console.log(a.name + " " + (a.digest || "-"));
    })()' > "$cache" 2>/dev/null
  [ -s "$cache" ]
}

published_check() { # asset-name local-sha
  name=$1
  local_sha=$2
  repo=${PUBLISHED%%:*}
  tag=${PUBLISHED#*:}
  if ! published_assets; then
    skip "published: cannot read $repo release $tag from here (no curl, no bun, or no network)"
    return
  fi
  if grep -q '^!' "$TMPROOT/published.txt"; then
    skip "published: GitHub would not answer for $repo $tag ($(grep -m1 '^!' "$TMPROOT/published.txt" | cut -c2-60))"
    return
  fi
  want=$(awk -v n="$name" '$1 == n { print $2; exit }' "$TMPROOT/published.txt")
  case "$want" in
    "") bad "published: $name is not an asset of $repo $tag" ;;
    "-") skip "published: $name carries no digest on GitHub, so it cannot be compared" ;;
    "sha256:$local_sha") pass "published: $name on $repo $tag is these bytes" ;;
    *) bad "published: this file is sha256:$local_sha; $repo $tag serves $want for $name. Two builds of one commit are different files (docs/BUILD_LOG.md), so a red here means these are not the released bytes: it can only pass against the file that was uploaded." ;;
  esac
}

verify() {
  archive=$1
  case "$archive" in
    /*|[A-Za-z]:*) ;;
    *) archive=$(pwd)/$archive ;;
  esac
  if [ ! -f "$archive" ]; then
    bad "no such archive: $archive"
    return
  fi
  base=${archive##*/}
  echo
  echo "== $base"

  platform=""
  case "$base" in
    *-linux-x64.tar.gz) platform=linux ;;
    *-windows-x64.tar.gz) platform=windows ;;
  esac
  version=$(printf '%s\n' "$base" \
    | sed -n 's/^.*-\([0-9][0-9.]*\)-\(linux\|windows\)-x64\.tar\.gz$/\1/p')
  [ -n "$EXPECT_VERSION" ] && version=$EXPECT_VERSION
  [ -n "$platform" ] || bad "name is not <app>-<version>-<linux|windows>-x64.tar.gz, so the layout and version cannot be checked"

  # ---- 1. digest -------------------------------------------------------------------------------
  sumsfile=$SUMS
  [ -z "$sumsfile" ] && sumsfile=$(dirname -- "$archive")/SHA256SUMS.txt
  # Read through stdin, not by name: coreutils prefixes an escaped line with a backslash when the
  # path holds one, and on Windows every path does — so `cut` used to hand back `bc123…` and
  # report a digest mismatch against a file that was correct.
  have=$(sha256sum < "$archive" | cut -d' ' -f1)
  if [ -f "$sumsfile" ]; then
    want=$(awk -v n="$base" 'substr($0, length($0) - length(n) + 1) == n { print $1; exit }' "$sumsfile")
    if [ -z "$want" ]; then
      bad "no line for $base in ${sumsfile##*/}"
    elif [ "$want" = "$have" ]; then
      pass "digest matches ${sumsfile##*/} (${have})"
    else
      bad "digest differs from ${sumsfile##*/}: listed $want, file is $have"
    fi
  else
    skip "no ${sumsfile##*/} beside the archive — nothing to verify the download against"
  fi
  [ -n "$PUBLISHED" ] && published_check "$base" "$have"

  # ---- 2. gzip header --------------------------------------------------------------------------
  magic=$(od -An -tx1 -N4 "$archive" | tr -d ' \n')
  gmtime=$(od -An -tx1 -j4 -N4 "$archive" | tr -d ' \n')
  gflags=$(od -An -tx1 -j8 -N1 "$archive" | tr -d ' \n')
  if [ "$magic" != "1f8b0800" ]; then
    bad "not a gzip stream (first bytes $magic)"
  elif [ "$gmtime" = "00000000" ] && [ "$gflags" = "00" ]; then
    pass "gzip header: no build time, no original filename ($magic$gmtime$gflags)"
  else
    bad "gzip header carries a timestamp or a name (mtime=$gmtime flags=$gflags)"
  fi

  # ---- 3. member headers, one read --------------------------------------------------------------
  list=$TMPROOT/$(basename "$archive" .tar.gz).list
  modes=$TMPROOT/$(basename "$archive" .tar.gz).modes
  # --numeric-owner: without it tar prints uid 0 as `root` on any host whose passwd file has an entry
  # for it, so the owner check would pass here and go red on the first Linux runner. Numbers everywhere.
  # Read it by name from its own folder. Passed as a path, a Windows archive name (C:…) is taken
  # for a remote host and GNU tar on Windows answers "Cannot connect to C:".
  if ! ( cd "$(dirname -- "$archive")" && tar --numeric-owner -tvf "$(basename -- "$archive")" ) > "$list" 2> "$TMPROOT/tar.err"; then
    bad "tar cannot read the archive: $(head -1 "$TMPROOT/tar.err")"
    return
  fi
  members=$(wc -l < "$list" | tr -d ' ')
  awk '{ mode=$1; $1=$2=$3=$4=$5=""; sub(/^ +/, ""); print mode "\t" $0 }' "$list" > "$modes"

  owners=$(awk '{ print $2 }' "$list" | sort -u | tr '\n' ' ')
  if [ "$owners" = "0/0 " ]; then
    pass "member headers: 0/0 on all $members members — the packing account is not in the archive"
  else
    bad "member headers name an account: $owners (expected 0/0 only)"
  fi

  mtimes=$(awk '{ print $4 " " $5 }' "$list" | sort -u | tr '\n' ',')
  mtime_count=$(awk '{ print $4 " " $5 }' "$list" | sort -u | wc -l | tr -d ' ')
  if [ "$mtime_count" = "1" ]; then
    measure "member mtimes: one value (${mtimes%,}) — pinned by dist.sh since 1.0.1; note that a rebuild on another machine is still not byte-identical (docs/BUILD_LOG.md)"
  else
    measure "member mtimes: $mtime_count distinct values — same files, different bytes on every rebuild"
  fi

  [ "$VERBOSE" = 1 ] && note "members: $members, sum of member sizes: $(awk '{ s += $3 } END { printf "%.0f", s }' "$list") bytes"

  # ---- 4. the layout a runtime needs ------------------------------------------------------------
  if [ "$platform" = "linux" ]; then binary=./rolling-papers; else binary=./rolling-papers.exe; fi
  for m in "$binary" ./README.md ./README-FIRST.txt ./LICENSE ./THIRD-PARTY.md ./IM-FELL-ENGLISH-OFL.txt; do
    if awk -F'\t' -v n="$m" '$2 == n { found = 1 } END { exit !found }' "$modes"; then :; else
      bad "missing member: $m"
    fi
  done
  [ "$platform" = "linux" ] && ! awk -F'\t' -v n=./start.sh '$2 == n { found = 1 } END { exit !found }' "$modes" \
    && bad "missing member: ./start.sh"

  binmode=$(mode_of "$modes" "$binary")
  case "$binmode" in
    -*x*) pass "binary is executable inside the archive ($binmode)" ;;
    "") ;; # already reported as missing
    *) bad "binary mode is $binmode — extracting it gives a file Linux answers 'Permission denied' to" ;;
  esac
  if [ "$platform" = "linux" ]; then
    startmode=$(mode_of "$modes" ./start.sh)
    case "$startmode" in
      -*x*) pass "start.sh is executable ($startmode)" ;;
      "") ;;
      *) bad "start.sh mode is $startmode" ;;
    esac
  fi

  # ---- 5. one unpack, every content check on the tree -------------------------------------------
  tree=$TMPROOT/$(basename "$archive" .tar.gz).d
  mkdir -p "$tree"
  if ! ( cd "$(dirname -- "$archive")" && tar -xzf "$(basename -- "$archive")" -C "$tree" ) 2> "$TMPROOT/tar.err"; then
    bad "unpacking failed: $(head -1 "$TMPROOT/tar.err")"
    return
  fi

  if [ -n "$EMIT" ]; then
    emit_allowlist "$tree" "$EMIT"
    return
  fi

  if [ -z "$version" ]; then
    skip "version checks: no version in the name"
  elif grep -q -- "$version" "$tree/README-FIRST.txt" 2>/dev/null; then
    pass "README-FIRST names $version"
  elif [ "$platform" = "windows" ]; then
    skip "README-FIRST: the Windows instructions name no archive, so no version can disagree with it"
  else
    bad "README-FIRST never names $version — a downloader is told to unpack something else"
  fi
  if [ -f "$tree/README-FIRST.txt" ] && grep -q '@VERSION@' "$tree/README-FIRST.txt"; then
    bad "README-FIRST still carries @VERSION@ — the substitution did not run"
  else
    pass "README-FIRST has no template left in it"
  fi
  # README.md travels into every archive verbatim, and it names the archive in its unpack commands
  # and in the --published example. So a version left over from the last release is not cosmetic:
  # it tells a downloader to untar a filename they do not have, and nothing inside a downloaded
  # tarball can be corrected afterwards. README-FIRST is templated; this one is the author's text,
  # so it is checked instead. Every archive name and tag in it has to be the archive's own version —
  # one stale line fails the build, which is the only way a fourth release running cannot happen.
  if [ -z "$version" ]; then
    skip "README version: no version in the name"
  elif [ ! -f "$tree/README.md" ]; then
    : # already reported as a missing member
  else
    named=$(
      sed -n 's/.*rolling-papers-\([0-9][0-9.]*\)-[a-z][a-z]*-x64\.tar\.gz.*/\1/p' "$tree/README.md"
      sed -n 's/.*rolling-papers:v\([0-9][0-9.]*\).*/\1/p' "$tree/README.md"
    )
    named=$(printf '%s\n' "$named" | sed '/^$/d' | sort -u)
    if [ -z "$named" ]; then
      bad "README names no archive filename at all — its unpack commands cannot be followed"
    else
      stale=0
      for n in $named; do
        if [ "$n" != "$version" ]; then
          stale=1
          bad "README names $n where the archive is $version — bump README.md before packaging"
        fi
      done
      [ "$stale" = 0 ] && pass "README names $version in every place it names an archive"
    fi
  fi
  if head -1 "$tree/LICENSE" 2>/dev/null | grep -qi 'MIT License'; then
    pass "LICENSE is the MIT text"
  else
    bad "LICENSE does not start with the MIT licence line"
  fi

  amydir=$(ls -d "$tree"/vendor/amy/*/ 2>/dev/null | head -1)
  if [ -z "$amydir" ]; then
    bad "no vendor/amy/<version>/ — the binary will refuse to sign"
  elif ! ls "$amydir"/lib/*.jar > /dev/null 2>&1; then
    bad "vendor/amy is present but carries no jar: $(basename "$amydir")"
  else
    pass "amy is bundled: $(basename "$amydir") with $(ls "$amydir"/lib/*.jar | wc -l | tr -d ' ') jar(s)"
    pin=$SELF/../packaging/amy-pin.txt
    if [ -f "$pin" ]; then
      pinned=$(awk -v p="$platform" '!/^#/ && $1 == p { print $2; exit }' "$pin")
      [ -n "$pinned" ] && [ "$pinned" != "$(basename "$amydir")" ] \
        && bad "bundled amy is $(basename "$amydir"), packaging/amy-pin.txt says $pinned"
    fi
  fi

  # One pass. -Z puts a NUL after each filename, so a Windows path containing a colon cannot be
  # mistaken for the match; the match itself is never printed.
  #
  # Both inputs to this sweep can be absent, and an absent input must never read as a clean result: a
  # green line that says "no term" when no term list was loaded is the tool lying about its own work.
  raw=$TMPROOT/$(basename "$archive" .tar.gz).hits
  pattern=$SHAPES
  term_count=0
  term_blocked=0
  if [ -n "$TERMS" ] && [ ! -f "$TERMS" ]; then
    term_blocked=1
    bad "no terms file at $TERMS — the literal-term sweep cannot run, so this archive's names were not checked"
  elif [ -n "$TERMS" ]; then
    term_count=$(grep -v '^[[:space:]]*#' "$TERMS" 2>/dev/null | grep -c -v '^[[:space:]]*$' || true)
    note "named terms: $term_count — a green sweep means none of them appear"
  else
    note "no terms file (scripts/release-terms.local.txt is gitignored) — no literal term was checked"
  fi
  if [ -z "$ALLOW" ]; then
    note "no allowlist (scripts/release-emails-allow.txt not found) — every address counts as unlisted"
  elif [ ! -f "$ALLOW" ]; then
    bad "no allowlist at $ALLOW — every address would fail"
  fi
  terms=$(term_pattern)
  [ -n "$terms" ] && pattern="$pattern|$terms"
  grep -a -o -Z -i -r -E -e "$pattern" "$tree" 2>/dev/null | tr '\0' '\t' > "$raw" || true

  # Every path below reaches awk through the environment, never through -v: awk escape-processes a -v
  # value, so a native path loses its backslashes on the way in and the file reads as empty with no
  # error to show for it. ENVIRON holds the string exactly as given. The tree prefix is stripped with
  # index() rather than sub(), for the same reason — a native path is also a mangled regex.
  ALLOWF="$ALLOW" TERMSF="$TERMS" TREE="$tree/" awk -F'\t' \
      -v have_terms="$([ -n "$terms" ] && echo 1 || echo 0)" '
    function cls(m,   k) {
      k = tolower(m)
      if (have_terms && (k in term)) return "term"
      if (k ~ /^npub1/) return "npub"
      if (k ~ /^[a-z0-9._%+-]+@/) return "email"
      if (k ~ /^c:[\\\/]/) return "windows-home"
      if (k ~ /^\/users\//) return "macos-home"
      if (k ~ /^\/home\//) return "unix-home"
      return "other"
    }
    BEGIN {
      failures = 0
      termsf = ENVIRON["TERMSF"]
      allowf = ENVIRON["ALLOWF"]
      p = ENVIRON["TREE"]
      # A list that loads nothing is a sweep that did not run. An empty allowlist fails every address it
      # finds, but an archive carrying none went green with the sweep switched off; so both counts are
      # checked here rather than assumed, and the allowlist size is printed so a green run shows it.
      if (have_terms) {
        while ((getline line < termsf) > 0) {
          sub(/\r$/, "", line)
          gsub(/^[ \t]+|[ \t]+$/, "", line)
          if (line == "" || line ~ /^#/) continue
          term[tolower(line)] = ++nterms
        }
        close(termsf)
        if (nterms == 0) printf "FAIL|sweep: no terms loaded from %s — the literal-term sweep did not run\n", termsf
      }
      if (allowf != "") {
        while ((getline line < allowf) > 0) {
          sub(/\r$/, "", line)
          gsub(/^[ \t]+|[ \t]+$/, "", line)
          if (line == "" || line ~ /^#/) continue
          allowed[tolower(line)] = 1
          nallowed++
        }
        close(allowf)
        if (nallowed == 0) printf "FAIL|sweep: allowlist at %s loaded 0 addresses — nothing could have been allowed\n", allowf
        else printf "size|sweep: %d allowlisted address(es) to check against\n", nallowed
      }
    }
    {
      file = $1; m = $2
      if (index(file, p) == 1) file = substr(file, length(p) + 1)
      c = cls(m)
      if (file ~ /^vendor\/amy\//) { jar[c]++; next }
      if (c == "email" && (tolower(m) in allowed)) { chosen[c]++; next }
      if (c == "other") { other++; next }
      real[c]++
      if (!(c in seen)) { seen[c] = file }
      if (seen_count[c] < 3 && file != seen[c]) { more[c, seen_count[c]++] = file }
    }
    END {
      split("windows-home macos-home unix-home npub email term", order, " ")
      for (i = 1; i <= 6; i++) {
        c = order[i]
        if (c in real) {
          failures = 1
          if (c == "email") printf "FAIL|sweep: %d email hit(s) not on the allowlist\n", real[c]
          else printf "FAIL|sweep: %d %s hit(s) outside third-party jars\n", real[c], c
          printf "info|sweep: %s — first hit in %s\n", c, seen[c]
          for (j = 0; j < seen_count[c]; j++) printf "info|sweep: %s — also in %s\n", c, more[c, j]
        }
        if (c in chosen) printf "info|sweep: %d %s hit(s), on the allowlist\n", chosen[c], c
        if (c in jar) printf "info|sweep: %d %s hit(s) inside third-party jars (reported, not failed)\n", jar[c], c
      }
      printf "status|%s\n", (failures ? "fail" : "ok")    }
  ' "$raw" > "$TMPROOT/sweep.txt"
  sweep_fail=$(grep -c '^FAIL|' "$TMPROOT/sweep.txt")
  if [ "$sweep_fail" -gt 0 ]; then
    CHECKS=$((CHECKS + sweep_fail))
    FAILS=$((FAILS + sweep_fail))
  elif [ "$term_blocked" = 1 ]; then
    note "content sweep: no identity shape — shapes only; the literal-term sweep did not run"
  else
    CHECKS=$((CHECKS + 1))
    if [ "$term_count" -gt 0 ]; then
      pass "content sweep: no identity shape, and none of the $term_count named terms"
    else
      pass "content sweep: no identity shape (no terms file, so no literal term was checked)"
    fi
  fi
  sed -n 's/^FAIL|/  FAIL    /p; s/^info|/  info    /p; s/^size|/  info    /p' "$TMPROOT/sweep.txt"
  grep -q '^info|' "$TMPROOT/sweep.txt" && note "nothing matched is printed above — file names only"

  # ---- 6. does it actually run ------------------------------------------------------------------
  if [ "$RUN" != 1 ]; then
    skip "run: not asked for (--run unpacks and starts it)"
  else
    host=""
    case "$(uname -s)" in
      MINGW*|MSYS*|CYGWIN*) host=windows ;;
      Linux*) host=linux ;;
      Darwin*) host=macos ;;
      *) host=unknown ;;
    esac
    if [ "$platform" != "$host" ]; then
      skip "run: this archive is $platform, this host is $host — cannot start it here"
    elif curl -s -o /dev/null --max-time 2 http://127.0.0.1:8787/ 2>/dev/null; then
      skip "run: something already answers on 127.0.0.1:8787 — stop the running app to test this one"
    else
      data=$(mktemp -d)
      log=$TMPROOT/run.log
      ( cd "$tree" && ROLLING_PAPERS_DATA_DIR="$data" ROLLING_PAPERS_NO_BROWSER=1 exec "./${binary#./}" ) > "$log" 2>&1 &
      rpid=$!
      i=0
      body=""
      while [ $i -lt 40 ]; do
        body=$(curl -s --max-time 2 http://127.0.0.1:8787/ 2>/dev/null || true)
        [ -n "$body" ] && break
        i=$((i + 1))
        sleep 1
      done
      kill "$rpid" 2>/dev/null
      wait "$rpid" 2>/dev/null
      rm -rf "$data"
      if printf '%s' "$body" | grep -q 'Rolling Papers'; then
        pass "run: started from a clean data folder and answered on 127.0.0.1:8787 after ${i}s"
      else
        bad "run: started and never answered — first line of its log: $(head -1 "$log" 2>/dev/null)"
      fi
    fi
  fi
}

for a in $ARCHIVES; do
  verify "$a"
done

echo
if [ "$FAILS" -eq 0 ]; then
  printf '== %d checks, 0 failed, %d measurement(s)\n' "$CHECKS" "$MEASURES"
  exit 0
fi
printf '== %d checks, %d FAILED, %d measurement(s)\n' "$CHECKS" "$FAILS" "$MEASURES"
exit 1
