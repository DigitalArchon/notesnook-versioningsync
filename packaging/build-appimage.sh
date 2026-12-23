#!/bin/bash
# Build the fork's AppImage reproducibly with rootless Podman (see packaging/README.md).
#   packaging/build-appimage.sh build   AppImage of HEAD -> dist/
#   packaging/build-appimage.sh check   build HEAD twice from scratch, under different conditions, and compare
# DIST=dir puts the results somewhere other than dist/.
# Only what is committed at HEAD is built, and SOURCE_DATE_EPOCH is HEAD's commit time.
# This machine needs rootless Podman and git, and https access for the downloads (all pinned).
set -euo pipefail

missing=""
command -v git >/dev/null || missing+=" git"
command -v podman >/dev/null || missing+=" podman(rootless)"
[ -z "$missing" ] || { echo "Nothing built. $0 needs these, which this machine lacks:$missing" >&2; exit 1; }

mode="${1:-build}"
case "$mode" in
    build|check) ;;
    *) echo "usage: $0 build|check" >&2; exit 2 ;;
esac
cd "$(git rev-parse --show-toplevel)"

# This script, the pins and the Containerfile are read from the working tree, so they must be HEAD's.
if [ -n "$(git status --porcelain -- packaging)" ]; then
    echo "Nothing built: packaging/ differs from HEAD, which is what gets built. Commit or stash:" >&2
    git status --short -- packaging >&2
    exit 1
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Note: HEAD is built, without the uncommitted changes in the working tree." >&2
fi
. packaging/appimage/pins.sh
. packaging/release.env
[[ "$RELEASE" =~ ^[1-9][0-9]*$ ]] || { echo "RELEASE must be a number from 1" >&2; exit 1; }

COMMIT="$(git rev-parse HEAD)"
EPOCH="$(git log -1 --format=%ct HEAD)"
UPSTREAM_VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' apps/desktop/package.json)"
[[ "$UPSTREAM_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$ ]] || { echo "no version in apps/desktop/package.json" >&2; exit 1; }
VERSION="$UPSTREAM_VERSION-$RELEASE"

# The host's CA bundle, for apt in the builder to reach the package snapshot over https. Only
# the builder image is made with it; apt checks what it fetches by signature.
host_ca_bundle() {
    local ca
    for ca in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt \
              /etc/ssl/ca-bundle.pem /etc/pki/tls/cert.pem /etc/ssl/cert.pem; do
        [ -f "$ca" ] && { printf '%s\n' "$ca"; return 0; }
    done
    echo "No CA bundle on this machine. Install the distribution's ca-certificates package." >&2
    return 1
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/notesnook-da-appimage"
mkdir -p "$CACHE"

TAG="localhost/notesnook-da-builder:$(cat packaging/appimage/Containerfile packaging/appimage/pins.sh | sha256sum | cut -c1-12)"
if ! podman image exists "$TAG"; then
    ca="$(host_ca_bundle)"
    mkdir "$WORK/context"
    install -m 0644 "$ca" "$WORK/context/hostca.crt"
    podman build -t "$TAG" \
        --build-arg BASE_IMAGE="$BASE_IMAGE" --build-arg APT_SNAPSHOT="$APT_SNAPSHOT" \
        -f packaging/appimage/Containerfile "$WORK/context"
fi

# HEAD's files as committed: no settings of this machine's git (line endings, filters, modes)
# take part. The phone apps and the help site aren't part of the desktop app.
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_ATTR_NOSYSTEM=1 \
    git -c core.autocrlf=false -c core.eol=lf -c tar.umask=0022 \
    archive --format=tar -o "$WORK/src.tar" "$COMMIT" -- . ':!apps/mobile' ':!fastlane' ':!docs'

run() {  # phase out-dir [podman options]
    local phase=$1 out=$2; shift 2
    mkdir -p "$out"
    podman run --rm --pull=never "$@" \
        -v "$WORK/src.tar:/src.tar:ro,Z" -v "$CACHE:/cache:z" -v "$out:/out:Z" \
        -e SOURCE_DATE_EPOCH="$EPOCH" -e VERSION="$VERSION" -e COMMIT="$COMMIT" "$TAG" \
        bash -c 'tar -xOf /src.tar packaging/appimage/build.sh > /tmp/build.sh && ${ON:-} bash /tmp/build.sh "$1"' _ "$phase"
}
DIST="$(mkdir -p "${DIST:-dist}" && cd "${DIST:-dist}" && pwd)"

echo "Building Notesnook (DA fork) $VERSION from ${COMMIT:0:12}" >&2
# Everything is downloaded, and checked, first; the build itself then has no network at all, so
# nothing that isn't pinned can get in.
run fetch "$WORK/fetch"
case "$mode" in
    build)
        run build "$DIST" --network=none ;;
    check)
        # one after the other, as each needs several GB of memory; the second on two CPUs (work
        # finishes in another order; taskset, as rootless Podman often can't limit them), under
        # another machine name, and 400 days from now (another year too; NO_FAKE_STAT, as faketime
        # would otherwise also shift the times read from files, which are the commit's)
        run build "$WORK/a" --network=none
        run build "$WORK/b" --network=none -e NO_FAKE_STAT=1 \
            -e ON="taskset -c 0,1 faketime -f +400d" --hostname=another-machine
        a="$(cut -d' ' -f1 "$WORK"/a/*.sha256)"; b="$(cut -d' ' -f1 "$WORK"/b/*.sha256)"
        if [ "$a" = "$b" ] && cmp -s "$WORK"/a/*.zsync "$WORK"/b/*.zsync; then
            cp "$WORK"/a/* "$DIST"/
            echo "Reproducible: both builds are $a"
        else
            rm -rf "$DIST/check-a" "$DIST/check-b"
            cp -r "$WORK/a" "$DIST/check-a" && cp -r "$WORK/b" "$DIST/check-b"
            echo "NOT reproducible: $a vs $b (both kept, in $DIST/check-a and check-b)" >&2
            exit 1
        fi ;;
esac
