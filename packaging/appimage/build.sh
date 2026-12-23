#!/bin/bash
# Runs inside the build container (see Containerfile); started by packaging/build-appimage.sh.
#   build.sh fetch   download everything into /cache, checking each against its pin
#   build.sh build   with no network: /src.tar -> /out/Notesnook-DA-<version>-<release>-x86_64.AppImage,
#                    its .sha256 and its .zsync
# Inputs are pinned (pins.sh, and the npm lockfiles) and every timestamp is SOURCE_DATE_EPOCH, so
# the same commit gives the same AppImage, byte for byte, on any machine.
set -euo pipefail
umask 022
export LC_ALL=C.UTF-8 TZ=UTC HOME=/tmp/home CI=1
: "${SOURCE_DATE_EPOCH:?}" "${VERSION:?}" "${COMMIT:?}"
phase="${1:?fetch or build}"

W=/work
mkdir -p "$HOME" "$W/src" /cache /opt/node /opt/yarn
tar -xf /src.tar -C "$W/src"
P="$W/src/packaging/appimage"
# shellcheck source=pins.sh
. "$P/pins.sh"

verify() { echo "$1  $2" | sha256sum -c --quiet - >/dev/null 2>&1; }
fetch() {  # url sha256 dest [other url]: have dest, as pinned; downloaded only in the fetch phase
    local url=$1 sum=$2 dest=$3 other=${4:-}
    [ -f "$dest" ] && verify "$sum" "$dest" && return 0
    [ "$phase" = fetch ] || { echo "$dest isn't as pinned" >&2; exit 1; }
    mkdir -p "$(dirname "$dest")"
    # https only, redirects included: a hash proves what arrived, not who saw it asked for
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest.part" "$url" ||
        { [ -n "$other" ] && curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest.part" "$other"; }
    verify "$sum" "$dest.part" || { echo "$url isn't what is pinned ($sum)" >&2; exit 1; }
    mv "$dest.part" "$dest"
}
ELECTRON_ZIP="electron-v$ELECTRON_VERSION-linux-x64.zip"
fetch "$NODE_URL" "$NODE_SHA256" /cache/node.tar.xz
fetch "$YARN_URL" "$YARN_SHA256" /cache/yarn.tgz
fetch "$ELECTRON_URL" "$ELECTRON_SHA256" "/cache/electron/$ELECTRON_ZIP"
fetch "$HEADERS_URL" "$HEADERS_SHA256" "/cache/electron-headers-$ELECTRON_VERSION.tar.gz"
fetch "$RUNTIME_URL" "$RUNTIME_SHA256" /cache/runtime-x86_64
fetch "$TOR_URL" "$TOR_SHA256" "/cache/$TOR_DEB" "$TOR_FALLBACK_URL"
for entry in "${TOR_LIBRARY_DEBS[@]}"; do
    read -r file sum <<< "$entry"
    fetch "$UBUNTU_FILES/${file//\~/%7E}" "$sum" "/cache/debs/$file"
done
while read -r sum file; do
    fetch "$THEMES_URL/$file" "$sum" "/cache/themes-$THEMES_COMMIT/$file"
done <<< "$THEMES_SHA256"

# toolchains, unpacked fresh every time
tar -xJf /cache/node.tar.xz -C /opt/node --strip-components=1 --no-same-owner
tar -xzf /cache/yarn.tgz -C /opt/yarn --strip-components=1 --no-same-owner
export PATH="/opt/node/bin:/opt/yarn/bin:$PATH"

# npm packages are kept in /cache/npm and checked against the lockfiles' integrity hashes whether
# they come from there or not. No install scripts are run.
export npm_config_cache=/cache/npm npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
cd "$W/src"
node "$P/list-packages.mjs" > "$W/packages"
echo . >> "$W/packages"
# A package whose lockfile has no hash for it would be taken as it comes.
while read -r dir; do
    node -e '
        const packages = Object.entries(require(process.argv[1]).packages);
        const bare = packages.filter(([k, v]) => k.startsWith("node_modules/") && !v.link && !v.inBundle && !v.integrity);
        if (bare.length) { console.error(`${process.argv[1]}: no hash for ${bare.map(([k]) => k.slice(13)).join(", ")}`); process.exit(1); }
    ' "$PWD/$dir/package-lock.json"
done < "$W/packages"
npm_ci() {  # [--offline]: every package's node_modules, four at a time (each in its own folder)
    xargs -a "$W/packages" -P 4 -I{} bash -c '
        cd "$1" && shift && npm ci --legacy-peer-deps --ignore-scripts --no-progress --loglevel=error "$@" >/dev/null ||
        { echo "npm ci failed in $PWD" >&2; exit 255; }' _ {} "$@"
}
if [ "$phase" = fetch ]; then
    lock="$(while read -r dir; do sha256sum "$dir/package-lock.json"; done < "$W/packages" | sha256sum | cut -c1-16)"
    if [ ! -e "/cache/npm-has-$lock" ]; then
        npm_ci
        touch "/cache/npm-has-$lock"
    fi
    exit 0
fi

echo "node $(node --version), npm $(npm --version), yarn $(yarn --version)"
npm_ci --offline
locked="$(node -p 'require("./apps/desktop/package-lock.json").packages["node_modules/electron"].version')"
[ "$locked" = "$ELECTRON_VERSION" ] || { echo "pins.sh has Electron $ELECTRON_VERSION, the lockfile $locked" >&2; exit 1; }
for lib in sqlite-better-trigram sqlite3-fts5-html; do
    [ -d "apps/desktop/node_modules/$lib-linux-x64" ] || { echo "$lib has no linux-x64 build installed" >&2; exit 1; }
done

# Upstream's patches (patch-package). Three can't be applied at upstream's own commit, and don't
# matter here: app-builder-lib's is for Snap packages, playwright-core's for tests, and css-what
# is no longer among the clipper's dependencies. Upstream's installer carries on past any that
# fails; here any other stops the build, so that a fix isn't lost without a word.
while read -r dir; do
    [ -d "$dir/patches" ] || continue
    if ! (cd "$dir" && npx --no-install patch-package) > "$W/patch.log" 2>&1 < /dev/null; then
        failed="$(sed -n 's/^Error: Patch file found for package \([^ ]*\) .*/\1/p; s/^\*\*ERROR\*\* Failed to apply patch for package \([^ ]*\) .*/\1/p' "$W/patch.log" | sort -u)"
        other="$(printf '%s\n' "$failed" | grep -v -x -e playwright-core -e app-builder-lib -e css-what || true)"
        if [ -z "$failed" ] || [ -n "$other" ]; then
            echo "Patches failed in $dir: ${other:-see below}" >&2; cat "$W/patch.log" >&2
            exit 1
        fi
    fi
done < "$W/packages"

# The default themes, put together as packages/theme/scripts/prebuild.mjs does, which then finds
# them there and fetches nothing.
T="/cache/themes-$THEMES_COMMIT" node --input-type=module -e '
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
    const out = "packages/theme/src/theme-engine/themes";
    mkdirSync(out, { recursive: true });
    for (const id of ["default-light", "default-dark"]) {
        const from = (file) => readFileSync(`${process.env.T}/${id}/v1/${file}`, "utf8");
        const theme = { ...JSON.parse(from("theme.json")), $schema: undefined, codeBlockCSS: from("code-block.css") };
        writeFileSync(`${out}/${id}.json`, JSON.stringify(theme));
    }'

# The app says which build it is: 3.4.15-da1.0123456-desktop
export GIT_HASH="da${VERSION##*-}.${COMMIT:0:7}"
export NODE_OPTIONS=--max-old-space-size=4096
npm run tx @notesnook/web:build:desktop
cd apps/desktop
npm run release

# Packed by electron-builder, as upstream does, up to the unpacked app. It compiles the database
# driver against Electron's headers; the build path is mapped out of what the compiler writes.
mkdir "$W/headers"
tar -xzf "/cache/electron-headers-$ELECTRON_VERSION.tar.gz" -C "$W/headers" --strip-components=1 --no-same-owner
export npm_config_nodedir="$W/headers"
# (V8's headers no longer compile with GCC, only with Clang, which Electron itself is built with)
export CC=clang-15 CXX=clang++-15
export CFLAGS="-ffile-prefix-map=$W=/build" CXXFLAGS="-ffile-prefix-map=$W=/build"
npx --no-install electron-builder --dir --x64 --config=electron-builder.config.js \
    -c.electronDist=/cache/electron -p never
U="$W/src/apps/desktop/output/linux-unpacked"
D="$U/resources/app.asar.unpacked/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
newest="$(objdump -T "$D" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -1)"
echo "the database driver needs $newest"

# AppDir layout (AppImage spec): entry point, desktop entry, icons, the app
A="$W/AppDir"
mkdir -p "$A/usr/lib" "$A/usr/share/applications" "$A/usr/share/doc/notesnook-da"
cp -a "$U" "$A/usr/lib/notesnook-da"
install -m 755 "$P/AppRun" "$A/AppRun"
sed "s/@VERSION@/$VERSION/" "$P/notesnook-da.desktop" > "$A/notesnook-da.desktop"
grep -qx "X-AppImage-Version=$VERSION" "$A/notesnook-da.desktop"
desktop-file-validate "$A/notesnook-da.desktop"
ln -s ../../../notesnook-da.desktop "$A/usr/share/applications/notesnook-da.desktop"
for size in 16 24 32 48 64 128 256 512; do
    install -D -m 644 "assets/icons/${size}x$size.png" "$A/usr/share/icons/hicolor/${size}x$size/apps/notesnook-da.png"
done
install -m 644 assets/icons/256x256.png "$A/notesnook-da.png"
ln -s notesnook-da.png "$A/.DirIcon"
install -m 644 "$W/src/LICENSE" "$A/usr/share/doc/notesnook-da/LICENSE"
. "$P/tor.sh"

# Nothing in the image may name the folders it was built in, or hold an update feed.
# (Chromium's licences have web addresses with /work/ in them.)
if named="$(grep -rlaF --exclude=LICENSES.chromium.html -e "$W/" -e /opt/node -e "$HOME" "$A")"; then
    echo "These name a build folder:" >&2; echo "$named" >&2
    exit 1
fi
[ -z "$(find "$A" -name 'app-update.yml')" ] || { echo "app-update.yml is back in the package" >&2; exit 1; }

chmod -R u+rwX,go+rX,go-w "$A"
find "$A" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
# (mksquashfs takes every timestamp from SOURCE_DATE_EPOCH by itself)
mksquashfs "$A" "$W/app.squashfs" -quiet -no-progress -noappend -root-owned -no-xattrs \
    -comp zstd -Xcompression-level 19 -b 1M

NAME="Notesnook-DA-$VERSION-x86_64.AppImage"
# Update information, in the runtime's .upd_info section, where AppImageUpdate, Gear Lever and
# AppImageLauncher read it: the latest GitHub release's .zsync, made below, from which an updater
# fetches only the blocks that changed and checks the result against the SHA-1 the .zsync carries.
cp /cache/runtime-x86_64 "$W/runtime"
info="gh-releases-zsync|$GITHUB_OWNER|$GITHUB_REPO|latest|Notesnook-DA-*-x86_64.AppImage.zsync"
read -r off size < <(readelf -SW "$W/runtime" \
    | sed -n 's/.*\.upd_info *PROGBITS *[0-9a-f]* *\([0-9a-f]*\) *\([0-9a-f]*\).*/\1 \2/p')
[ -n "${off:-}" ] || { echo "the runtime has no .upd_info section" >&2; exit 1; }
off=$((16#$off)) size=$((16#$size))
[ "${#info}" -lt "$size" ] || { echo "update information too long for .upd_info" >&2; exit 1; }
[ "$(dd if="$W/runtime" bs=1 skip="$off" count="$size" status=none | tr -d '\0' | wc -c)" = 0 ] \
    || { echo "the runtime's .upd_info isn't empty" >&2; exit 1; }
printf '%s' "$info" | dd of="$W/runtime" bs=1 seek="$off" conv=notrunc status=none
cat "$W/runtime" "$W/app.squashfs" > "/out/$NAME"
chmod 755 "/out/$NAME"
# zsyncmake writes the file's modification time into the .zsync: the commit's, like everything else
touch -d "@$SOURCE_DATE_EPOCH" "/out/$NAME"
(cd /out && rm -f "$NAME.zsync" && zsyncmake -u "$NAME" -o "$NAME.zsync" "$NAME" >/dev/null)
(cd /out && sha256sum "$NAME" > "$NAME.sha256" && cat "$NAME.sha256")
