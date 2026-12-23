# Sourced by build.sh: puts tor, exactly the libraries it loads (all but glibc's), and their licences
# in the AppDir. They get a folder of their own, which the app gives as library path to tor alone
# (apps/desktop/src/da/tor/process.ts), so that they never stand in for a library of the app's.
TORDIR="$A/usr/lib/tor"
LICENCES="$A/usr/share/licenses/tor"
mkdir -p "$TORDIR" "$LICENCES/texts" "$W/tor-libraries"
dpkg-deb -x "/cache/$TOR_DEB" "$W/tor"
install -m 755 "$W/tor/usr/bin/tor" "$TORDIR/tor"
install -D -m 644 "$W/tor/usr/share/doc/tor/copyright" "$LICENCES/tor/copyright"
for entry in "${TOR_LIBRARY_DEBS[@]}"; do
    file="${entry%% *}"; package="${file%%_*}"
    dpkg-deb -x "/cache/debs/$file" "$W/tor-libraries/$package"
    install -D -m 644 "$W/tor-libraries/$package/usr/share/doc/$package/copyright" "$LICENCES/$package/copyright"
done
# what each needs, and what that needs in turn, until there is no more
queue=("$TORDIR/tor")
while [ ${#queue[@]} -gt 0 ]; do
    needed="$(objdump -p "${queue[0]}" | awk '$1 == "NEEDED" {print $2}')"
    queue=("${queue[@]:1}")
    for lib in $needed; do
        case "$lib" in libc.so.6 | libm.so.6 | libpthread.so.0 | libdl.so.2 | librt.so.1 | ld-linux-x86-64.so.2) continue ;; esac
        [ -e "$TORDIR/$lib" ] && continue
        from="$(find "$W/tor-libraries" -name "$lib" | sort | head -1)"
        [ -n "$from" ] || { echo "no package in pins.sh brings $lib, which tor needs" >&2; exit 1; }
        install -m 644 "$(readlink -f "$from")" "$TORDIR/$lib"
        queue+=("$TORDIR/$lib")
    done
done
for file in "$TORDIR"/*; do
    newest="$(objdump -T "$file" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -1)"
    [ "$(printf '%s\n' GLIBC_2.35 "$newest" | sort -V | tail -1)" = GLIBC_2.35 ] ||
        { echo "$file needs $newest" >&2; exit 1; }
done
env -i LD_LIBRARY_PATH="$TORDIR" "$TORDIR/tor" --version > "$W/tor-version"
grep -q "^Tor version $TOR_VERSION\." "$W/tor-version" && grep -q 'GNU General Public License' "$W/tor-version" ||
    { echo "the bundled tor isn't the one pins.sh names:" >&2; cat "$W/tor-version" >&2; exit 1; }
install -m 644 "$P"/licenses/tor/*.txt "$LICENCES/texts/"
sed -e "s|@TOR_VERSION@|$TOR_VERSION|g" -e "s|@TOR_DEB@|$TOR_DEB|g" -e "s|@TOR_SOURCE_SHA256@|$TOR_SOURCE_SHA256|g" \
    -e "s|@TOR_RELEASE@|$(dirname "${TOR_FALLBACK_URL/\/download\//\/tag\/}")|g" "$P/licenses/tor-notice.txt" > "$LICENCES/NOTICE.txt"
for entry in "${TOR_LIBRARY_DEBS[@]}"; do echo "  ${entry%% *}"; done >> "$LICENCES/NOTICE.txt"
echo "tor $TOR_VERSION, with $(($(find "$TORDIR" -type f | wc -l) - 1)) libraries"
