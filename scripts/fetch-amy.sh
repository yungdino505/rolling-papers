#!/bin/sh
# Fetch the pinned amy release for one platform into .cache/amy/<platform>/<version>.
#
# amy is somebody else's build, 130 MB, and it does not belong in this repo — so it is downloaded
# from the official release named in packaging/amy-pin.txt, checked against the sha256 GitHub
# publishes for that asset, and unpacked. Anything but an exact match is refused.
#
#   sh scripts/fetch-amy.sh linux
#   sh scripts/fetch-amy.sh win
set -e

PLATFORM="${1:-}"
case "$PLATFORM" in
  linux|win) ;;
  *) echo "usage: $0 linux|win" >&2; exit 2 ;;
esac

PIN=packaging/amy-pin.txt
line=$(awk -v p="$PLATFORM" '!/^#/ && $1==p {print; exit}' "$PIN")
if [ -z "$line" ]; then echo "no pin for $PLATFORM in $PIN" >&2; exit 1; fi
VERSION=$(echo "$line" | awk '{print $2}')
URL=$(echo "$line" | awk '{print $3}')
WANT=$(echo "$line" | awk '{print $4}')

DEST=".cache/amy/$PLATFORM"
ARCHIVE="$DEST/$(basename "$URL")"
mkdir -p "$DEST"

hash_of() { sha256sum "$1" | cut -d' ' -f1; }

if [ ! -f "$ARCHIVE" ] || [ "$(hash_of "$ARCHIVE")" != "$WANT" ]; then
  echo "==> downloading amy $VERSION ($PLATFORM)"
  curl -fL --retry 3 --retry-delay 2 -o "$ARCHIVE.part" "$URL"
  GOT=$(hash_of "$ARCHIVE.part")
  if [ "$GOT" != "$WANT" ]; then
    echo "checksum mismatch for $URL" >&2
    echo "  expected $WANT" >&2
    echo "  got      $GOT" >&2
    rm -f "$ARCHIVE.part"
    exit 1
  fi
  mv "$ARCHIVE.part" "$ARCHIVE"
else
  echo "==> amy $VERSION archive already here and matches its hash"
fi

rm -rf "$DEST/unpack" "$DEST/$VERSION"
mkdir -p "$DEST/unpack"
case "$ARCHIVE" in
  *.tar.gz) tar xzf "$ARCHIVE" -C "$DEST/unpack" ;;
  *.zip)    unzip -q "$ARCHIVE" -d "$DEST/unpack" ;;
  *) echo "unknown archive type: $ARCHIVE" >&2; exit 1 ;;
esac
mv "$DEST/unpack/amy" "$DEST/$VERSION"
rm -rf "$DEST/unpack"

echo "==> amy $VERSION ready at $DEST/$VERSION ($(du -sh "$DEST/$VERSION" | cut -f1))"
