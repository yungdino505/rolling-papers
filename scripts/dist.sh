#!/bin/sh
# Build the two release archives, each carrying its own amy.
#
# amy is fetched from the official Amethyst release pinned in packaging/amy-pin.txt and checked
# against its sha256 — never vendored into this repo, never rebuilt here. The app prefers a copy the
# user installed themselves (AMY_ROOT, then bundled, then PATH), so shipping one costs no trust:
# somebody who has their own amy still runs theirs.
set -e
OUT=out/dist
VERSION=$(awk -F'"' '/"version"/ {print $4; exit}' package.json)
AMY_VERSION=$(awk '!/^#/ && $1=="linux" {print $2; exit}' packaging/amy-pin.txt)

# No build time in the bytes. tar stamps every member with the mtime of the file on disk, so one set of
# sources built twice hashed differently for no reason — and a rebuild could not tell you whether your
# tree had changed. Pinning the mtime to the commit being built makes two builds of one commit in one
# directory identical, and --sort=name fixes member order, which otherwise follows directory order.
#
# What this does NOT give you is a byte-identical rebuild on another machine. Measured 2026-12-16: the
# same sources in three different build directories produced binaries of 110,307,504, 110,303,408 and
# 110,307,504 bytes, and therefore three archive digests. Every byte outside the compiled binary is
# identical; the binary is the variable, and the cause is not known yet. Do not describe these archives
# as reproducible from a tag until that is settled.
#
# SOURCE_DATE_EPOCH is the packagers' convention and may be set by a caller; unset, it is the commit
# time of HEAD. A dirty tree warns rather than refuses: the archive is still checkable, it just is not
# the commit it is stamped with.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  SOURCE_DATE_EPOCH=$(git log -1 --format=%ct 2>/dev/null || true)
fi
MTIME=""
if [ -n "${SOURCE_DATE_EPOCH:-}" ] && [ "${SOURCE_DATE_EPOCH:-0}" != "0" ]; then
  MTIME="--mtime=@$SOURCE_DATE_EPOCH"
  echo "==> mtime pinned to $SOURCE_DATE_EPOCH ($(git log -1 --format=%cI 2>/dev/null || echo 'no commit'))"
  if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
    echo "warn: working tree differs from $(git rev-parse --short HEAD 2>/dev/null) — this archive is not that commit's content" >&2
  fi
else
  echo "warn: no SOURCE_DATE_EPOCH and no git history — these archives will not be reproducible" >&2
fi

rm -rf "$OUT"
mkdir -p "$OUT/linux" "$OUT/win"

echo "==> linux x64"
bun build --compile --target=bun-linux-x64 ./src/server.ts --outfile "$OUT/linux/rolling-papers"
echo "==> windows x64"
bun build --compile --target=bun-windows-x64 ./src/server.ts --outfile "$OUT/win/rolling-papers.exe"

# amy, per platform, from the pinned official archive. Refuse to build a "bundled" release that is
# not actually bundled.
for p in linux win; do
  if [ ! -d ".cache/amy/$p/$AMY_VERSION/lib" ]; then
    echo "amy $AMY_VERSION for $p is not fetched: run sh scripts/fetch-amy.sh $p" >&2
    exit 1
  fi
  rm -rf "$OUT/$p/vendor/amy"
  mkdir -p "$OUT/$p/vendor/amy"
  cp -R ".cache/amy/$p/$AMY_VERSION" "$OUT/$p/vendor/amy/$AMY_VERSION"
  cp packaging/amy-LICENSE.txt "$OUT/$p/vendor/amy/$AMY_VERSION/LICENSE"
done

for d in linux win; do
  cp LICENSE THIRD-PARTY.md IM-FELL-ENGLISH-OFL.txt README.md "$OUT/$d/"
  # Line endings. A build tree is usually a Windows checkout, so these copies carry CRLF while the
  # committed blobs carry LF: every one of them shipped with a carriage return on every line, and only
  # the two generated files below escaped it. Nothing breaks, and the archive stops agreeing with the
  # tag byte for byte, which is the kind of difference a reader notices before we do.
  for f in "$OUT/$d"/*.md "$OUT/$d"/*.txt "$OUT/$d"/LICENSE; do
    tr -d '\r' < "$f" > "$f.lf" && mv "$f.lf" "$f"
  done
done
# The unpack instruction names the archive it travels in, so it has to carry that archive's version:
# a 1.0.0 tarball telling the user to unpack 0.1.0 fails on the first command they run, and nothing
# in the tarball can be fixed after it is downloaded. Templated on both platforms, so the text and the
# filename can never disagree — a forgotten substitution ships a visible @VERSION@ instead of a
# plausible wrong number, and verify-release.sh fails the build on it.
sed "s/@VERSION@/$VERSION/g" packaging/README-FIRST-linux.txt > "$OUT/linux/README-FIRST.txt"
sed "s/@VERSION@/$VERSION/g" packaging/README-FIRST-windows.txt > "$OUT/win/README-FIRST.txt"
printf '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec ./rolling-papers "$@"\n' > "$OUT/linux/start.sh"
chmod +x "$OUT/linux/start.sh" 2>/dev/null || true

echo "==> archives"
# Windows cannot store unix permission bits, so set them in the archive: without this the
# extracted binary is 0644 and Linux answers "Permission denied".
#
# --owner/--group/--numeric-owner: tar writes the packing machine's account into every member header
# and `tar -tvf` prints it to anyone who looks, before extracting anything. That is the one identifying
# surface the tree cannot touch, because tar writes it, and it freezes on download — so it is set here
# rather than noticed in a review. `0/0` names nobody.
tar -czf "$OUT/rolling-papers-$VERSION-linux-x64.tar.gz" --mode='a+x' \
  --sort=name $MTIME --owner=0 --group=0 --numeric-owner -C "$OUT/linux" .
tar -czf "$OUT/rolling-papers-$VERSION-windows-x64.tar.gz" \
  --sort=name $MTIME --owner=0 --group=0 --numeric-owner -C "$OUT/win" .
ls -la "$OUT"/*.tar.gz | awk '{printf "%s %.0f MB\n", $9, $5/1048576}'
sha256sum "$OUT"/*.tar.gz

# The checksums ship as a third file beside the pair. A downloader cannot check a compiled
# binary against source they can read, and a hash printed in a build log is not something they
# can compare to. Bare filenames, so `sha256sum -c SHA256SUMS.txt` works in the folder they
# downloaded into.
echo "==> SHA256SUMS.txt"
( cd "$OUT" && sha256sum ./*.tar.gz > SHA256SUMS.txt && cat SHA256SUMS.txt )

# The gate. These are the checks that were run by hand twice in one day, now one pass over what was
# just built: member headers, the layout, the frozen text, the identity sweep, the digest. A red build
# means the archive is wrong, not that the check is fussy — which is why the mtime pin went in before
# the gate, so a failure here is never "the same sources hashed differently".
#
# --run is deliberately not used: it starts the app on 127.0.0.1:8787, which a build should not do on a
# machine that already has one running. Run it by hand against the archive about to be published.
echo "==> verify-release.sh"
sh "$(dirname "$0")/verify-release.sh" "$OUT"/*.tar.gz
