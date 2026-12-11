#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$ROOT"
TARGET=${1:-all}
case "$TARGET" in all|web|check|serve|clean|rebuild-toolchain|inspect|bench|bench-optimizations) ;; *) echo "Unknown build target: $TARGET" >&2; exit 2;; esac
INTERNAL="$ROOT/build/internal"
LOCK="$INTERNAL/build.lock"
CLEAN_ACL='group:everyone deny add_file,add_subdirectory'
seal_tree() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 0
    # Seal before listing children: no new entries can appear behind the
    # traversal. Deleting existing entries is still allowed.
    /bin/chmod +a# 0 "$CLEAN_ACL" "$1" || return 1
    printf '%s\0' "$1" >&4 || { /bin/chmod -a# 0 "$1"; return 1; }
    for SEAL_CHILD in "$1/"* "$1/".[!.]* "$1/"..?*; do
        seal_tree "$SEAL_CHILD" || return 1
    done
}
unseal_tree() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 0
    /usr/bin/xargs -0 /bin/sh -c '
        for SEALED_DIR do
            [ -d "$SEALED_DIR" ] && [ ! -L "$SEALED_DIR" ] || continue
            /bin/chmod -h -a# 0 "$SEALED_DIR" || exit 1
        done
    ' sh <&3
}
remove_tree() (
    # Finder may recreate .DS_Store while rm traverses an open directory.
    # Deny creation temporarily, then delete once. Change directories only;
    # symlink targets and hard-linked files must keep their permissions.
    trap 'exit 130' INT TERM HUP
    if [ -d "$1" ] && [ ! -L "$1" ]; then
        # Track only directories successfully sealed. Keep an unlinked journal
        # open outside the target, including when deleting the lock itself.
        JOURNAL=$(/usr/bin/mktemp "$LOCK/.clean.XXXXXX")
        trap '/bin/rm -f "$JOURNAL"' EXIT
        exec 3< "$JOURNAL" 4> "$JOURNAL"
        /bin/unlink "$JOURNAL"
        # Remove exactly the entry inserted at index 0, even if an identical
        # rule already existed. Skip directories already deleted.
        trap 'unseal_tree "$1"' EXIT
        seal_tree "$1" || exit 1
    fi
    /bin/rm -rf "$1"
)
release_lock() {
    remove_tree "$LOCK"
    if [ "$TARGET" = clean ]; then
        # Only remove empty parents after unlocking. A new build or Finder can
        # already be using them; never recursively delete them at this point.
        /bin/rmdir "$INTERNAL" 2>/dev/null || :
        /bin/rmdir "$ROOT/build" 2>/dev/null || :
    fi
}
if [ "${MANDELBROT_BUILD_INNER:-}" != 1 ]; then
    case "$ROOT" in *'"'*|*'\'*) echo 'Unsupported quotation character in project path' >&2; exit 2;; esac
    mkdir -p "$INTERNAL"
    if ! mkdir "$LOCK" 2>/dev/null; then
        if [ -f "$LOCK/pid" ]; then
            OWNER=$(cat "$LOCK/pid")
            if ! kill -0 "$OWNER" 2>/dev/null; then
                echo "Interrupted build lock ($OWNER). Remove build/internal/build.lock after verifying no build is running." >&2; exit 1
            fi
        fi
        echo 'Another build is running. Retry after it finishes; clean never interrupts it.' >&2
        exit 1
    fi
    echo $$ > "$LOCK/pid"
    trap 'release_lock' EXIT
    trap 'exit 130' INT TERM HUP
    # Acquire the lock before creating temporary files or replacing the profile.
    mkdir -p "$INTERNAL/tmp" "$INTERNAL/cache" "$INTERNAL/logs"
    cat > "$INTERNAL/build.sb" <<PROFILE
(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local"))
(deny file-write*)
(allow file-write* (subpath "$ROOT/build") (literal "/dev/null"))
PROFILE
    /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="$INTERNAL/tmp" \
        CLANG_MODULE_CACHE_PATH="$INTERNAL/cache/modules" MANDELBROT_BUILD_INNER=1 \
        MANDELBROT_DEVELOPER_DIR="${DEVELOPER_DIR:-}" \
        /usr/bin/sandbox-exec -f "$INTERNAL/build.sb" /bin/sh "$0" "$TARGET"
    if [ "$TARGET" = serve ]; then
        release_lock; trap - EXIT INT TERM HUP
        exec "$INTERNAL/host-tools/server" "$ROOT/build/web" 8080
    fi
    exit 0
fi
if [ "$TARGET" = clean ]; then
    # Keep the lock's directory alive until all generated contents are gone.
    for CLEAN_PARENT in "$ROOT/build" "$INTERNAL"; do
        for CLEAN_PATH in "$CLEAN_PARENT/"* "$CLEAN_PARENT/".[!.]* "$CLEAN_PARENT/"..?*; do
            [ "$CLEAN_PATH" != "$INTERNAL" ] && [ "$CLEAN_PATH" != "$LOCK" ] || continue
            remove_tree "$CLEAN_PATH"
        done
    done
    exit 0
fi
if [ "$TARGET" = rebuild-toolchain ]; then rm -rf "$INTERNAL/toolchain"; TARGET=web; fi
DEVELOPER=${MANDELBROT_DEVELOPER_DIR:-$(/usr/bin/xcode-select -p)}
if [ -x "$DEVELOPER/usr/bin/clang" ]; then
    CC="$DEVELOPER/usr/bin/clang"; LD="$DEVELOPER/usr/bin/ld"; SDK="$DEVELOPER/SDKs/MacOSX.sdk"
else
    CC="$DEVELOPER/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang"
    LD="$DEVELOPER/Toolchains/XcodeDefault.xctoolchain/usr/bin/ld"
    SDK="$DEVELOPER/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
fi
[ -x "$CC" ] && [ -x "$LD" ] && [ -d "$SDK" ] || { echo 'Install/select the Apple Command Line Tools first.' >&2; exit 1; }
SDKROOT=$SDK
export CC SDK LD SDKROOT
mkdir -p "$INTERNAL/state" "$INTERNAL/host-tools" "$INTERNAL/tests"
DESCRIPTOR="$INTERNAL/tmp/compiler-state"
{ "$CC" --version; printf '%s\n' "$CC" "$SDK"; /usr/bin/stat -f '%z %m' "$CC"; cat "$SDK/SDKSettings.json"; } > "$DESCRIPTOR"
snapshot() {
    SNAP="$INTERNAL/tmp/$1-inputs"
    rm -rf "$SNAP"; mkdir -p "$SNAP"
    cp "$DESCRIPTOR" "$SNAP/compiler"
    cp build-support/scripts/build.sh "$SNAP/recipe"
    shift
    for INPUT in "$@"; do
        mkdir -p "$SNAP/$(dirname "$INPUT")"
        cp -R "$INPUT" "$SNAP/$INPUT"
    done
}
unchanged() { [ -d "$INTERNAL/state/$1" ] && /usr/bin/diff -qr "$SNAP" "$INTERNAL/state/$1" >/dev/null; }
remember() { rm -rf "$INTERNAL/state/$1"; mv "$SNAP" "$INTERNAL/state/$1"; }
host_tool() {
    NAME=$1; shift
    snapshot "host-$NAME" "build-support/tools/$NAME.m"
    if [ ! -x "$INTERNAL/host-tools/$NAME" ] || ! unchanged "host-$NAME"; then
        "$CC" -O2 -fobjc-arc -isysroot "$SDK" --ld-path="$LD" "build-support/tools/$NAME.m" "$@" -o "$INTERNAL/tmp/$NAME"
        mv "$INTERNAL/tmp/$NAME" "$INTERNAL/host-tools/$NAME"
        remember "host-$NAME"
    fi
}
build_linker() {
    ARCHIVE=; COUNT=0
    for FILE in vendor/toolchain/xcc/* vendor/toolchain/xcc/.[!.]*; do
        [ -f "$FILE" ] || continue
        [ "$(basename "$FILE")" != .DS_Store ] || continue
        ARCHIVE=$FILE; COUNT=$((COUNT + 1))
    done
    [ "$COUNT" = 1 ] || { echo 'vendor/toolchain/xcc must contain exactly one original source archive.' >&2; exit 1; }
    snapshot linker build-support/patches/xcc-host-only.patch
    cp "$ARCHIVE" "$SNAP/archive"
    LINKER="$INTERNAL/toolchain/xcc/source/wcc"
    if [ -x "$LINKER" ] && unchanged linker; then return; fi
    echo 'Building the small WASM linker from its original source archive…'
    rm -rf "$INTERNAL/toolchain/xcc"
    mkdir -p "$INTERNAL/toolchain/xcc/unpack"
    /usr/bin/tar -xf "$ARCHIVE" -C "$INTERNAL/toolchain/xcc/unpack"
    set -- "$INTERNAL/toolchain/xcc/unpack/"*
    [ "$#" = 1 ] && [ -d "$1" ] || { echo 'Expected one upstream source root in archive.' >&2; exit 1; }
    mv "$1" "$INTERNAL/toolchain/xcc/source"
    (cd "$INTERNAL/toolchain/xcc/source" && /usr/bin/patch -p1 < "$ROOT/build-support/patches/xcc-host-only.patch" && \
        /usr/bin/make CC="\"$CC\"" OPTIMIZE=-O2 LDFLAGS="--ld-path=\"$LD\"" wcc) > "$INTERNAL/logs/xcc.log" 2>&1 || { cat "$INTERNAL/logs/xcc.log" >&2; exit 1; }
    remember linker
}
build_web() {
    build_linker
    host_tool package-check -framework Foundation -framework CoreGraphics -framework ImageIO
    host_tool site-assets -framework Foundation -framework CoreGraphics -framework ImageIO
    host_tool js-runner -framework Foundation -framework JavaScriptCore
    snapshot web core web assets build-support/patches/xcc-host-only.patch build-support/tools/package-check.m build-support/tools/site-assets.m build-support/tools/js-runner.m tests/wasm-smoke.js tests/nucleus-check.js vendor/SOURCE_ARCHIVES.md
    cp "$INTERNAL/state/linker/archive" "$SNAP/linker-archive"
    if [ ! -d build/web ] && [ -d "$INTERNAL/web/previous" ]; then mv "$INTERNAL/web/previous" build/web; fi
    if [ -f build/web/index.html ] && unchanged web && "$INTERNAL/host-tools/package-check" build/web; then echo 'Web app is current.'; return; fi
    WEB_SNAP=$SNAP
    echo 'Building optimized scalar/SIMD WASM and the offline website…'
    mkdir -p "$INTERNAL/wasm/objects"
    # -O3 is Clang's highest conforming optimization level. -Ofast is deprecated
    # and adds lossy fast-math semantics. The orbit keeps a fixed operation order.
    # A single translation unit enables whole-core inlining without LLVM LTO,
    # which the small XCC object linker does not consume.
    # The -raw modules store escape iteration and z_n instead of a colour
    # (MANDELBROT_RAW, see core/mandelbrot.c); the page loads them only for the
    # binary decomposition and distance colourings. The default modules are
    # compiled from the same sources without that macro.
    for VARIANT in scalar simd scalar-raw simd-raw; do
        set --
        case "$VARIANT" in simd*) set -- -msimd128;; esac
        case "$VARIANT" in *-raw) set -- "$@" -DMANDELBROT_RAW=1;; esac
        "$CC" --target=wasm32-unknown-unknown -ffreestanding -fno-builtin -O3 \
            -ffp-contract=off -fno-math-errno -std=c11 -Wall -Wextra -Werror "$@" \
            -c web/native/wasm-adapter.c -o "$INTERNAL/wasm/objects/$VARIANT.o"
        "$CC" --target=wasm32-unknown-unknown -ffreestanding -fno-builtin -O3 \
            -ffp-contract=off -fno-math-errno -std=c11 "$@" \
            -S web/native/wasm-adapter.c -o "$INTERNAL/wasm/engine-$VARIANT.s"
        EXPORTS='abi_version configure configure_view iteration_limit pixel_step render_tile output_address tile_width tile_height deep_allocate deep_input_address deep_digits deep_data_address deep_data_size deep_begin deep_reference deep_finish deep_configure deep_render_tile deep_stat_skipped deep_stat_fallbacks deep_needs_precision deep_default_options deep_set_options deep_reset_stats deep_grow_precision deep_render_tile_resume deep_tile_completed_pixels deep_stat_dd_fallbacks deep_stat_dd_iterations deep_stat_fixed_iterations deep_stat_reference_iterations deep_stat_local_references deep_stat_perturb_iterations deep_stat_certified_pixels deep_stat_certificate_iterations deep_stat_dd_perturb_iterations deep_stat_dd_perturb_pixels deep_set_reference_pause deep_reference_paused deep_probe'
        case "$VARIANT" in *-raw) EXPORTS="$EXPORTS raw_format raw_real_address raw_imag_address";; esac
        set --
        for NAME in $EXPORTS; do set -- "$@" -e "$NAME"; done
        "$LINKER" -nostdlib --entry-point= --stack-size=65536 "$@" \
            -o "$INTERNAL/wasm/engine-$VARIANT.wasm" "$INTERNAL/wasm/objects/$VARIANT.o"
        "$INTERNAL/host-tools/js-runner" "$INTERNAL/wasm/engine-$VARIANT.wasm" tests/wasm-smoke.js
    done
    # "Centre minibrot" (core/nucleus.c) is its own module, loaded only when
    # that menu item is used. The engines above never include it, so their
    # objects stay byte-identical. One scalar build suffices: it runs once.
    "$CC" --target=wasm32-unknown-unknown -ffreestanding -fno-builtin -O3 \
        -ffp-contract=off -fno-math-errno -std=c11 -Wall -Wextra -Werror \
        -c web/native/nucleus-adapter.c -o "$INTERNAL/wasm/objects/nucleus.o"
    set --
    for NAME in nucleus_abi nucleus_allocate nucleus_input_address nucleus_digits nucleus_grow_precision nucleus_begin \
        nucleus_real_sign nucleus_imag_sign nucleus_real nucleus_imag nucleus_exponent nucleus_error_mantissa \
        nucleus_error_exponent nucleus_period nucleus_newton nucleus_size nucleus_shape; do set -- "$@" -e "$NAME"; done
    "$LINKER" -nostdlib --entry-point= --stack-size=65536 "$@" \
        -o "$INTERNAL/wasm/nucleus.wasm" "$INTERNAL/wasm/objects/nucleus.o"
    "$INTERNAL/host-tools/js-runner" "$INTERNAL/wasm/nucleus.wasm" tests/nucleus-check.js
    RELEASE=$(/usr/bin/uuidgen | tr '[:upper:]' '[:lower:]')
    STAGE="$INTERNAL/web/staging"
    rm -rf "$STAGE"; mkdir -p "$STAGE/releases/$RELEASE"
    if [ -d build/web/releases ]; then cp -R build/web/releases/. "$STAGE/releases/"; fi
    cp web/presentation.js web/preview.js web/preview-worker.js web/app.js web/resize-scheduler.js web/image-export.js web/png-worker.js web/png-metadata.js web/srgb-profile.js web/engine-worker.js web/view.js web/navigation.js web/menu.js web/overview.js web/video-export.js web/video-plan.js web/mp4-muxer.js web/reference-worker.js web/tile-queue.js web/colouring.js web/nucleus.js web/nucleus-worker.js "$STAGE/releases/$RELEASE/"
    cp "$INTERNAL/wasm/"*.wasm "$STAGE/releases/$RELEASE/"
    cp "$INTERNAL/toolchain/xcc/source/LICENSE" "$STAGE/releases/$RELEASE/XCC-LICENSE.txt"
    printf '%s\n' "$RELEASE" > "$STAGE/release.txt"
    "$INTERNAL/host-tools/site-assets" assets/icon.png "$STAGE" "$RELEASE" web/index.html
    /usr/bin/sed "s/__RELEASE__/$RELEASE/g" web/service-worker.js > "$STAGE/service-worker.js"
    INVENTORY="$STAGE/releases/$RELEASE/offline-resources.json"
    printf '{"release":"%s","resources":[\n' "$RELEASE" > "$INVENTORY"
    FIRST=1
    for FILE in "$STAGE/releases/$RELEASE/"*; do
        [ "$FILE" != "$INVENTORY" ] || continue
        REL=${FILE#"$STAGE/"}; SIZE=$(/usr/bin/stat -f '%z' "$FILE")
        [ "$FIRST" = 1 ] || printf ',\n' >> "$INVENTORY"
        FIRST=0; printf ' {"path":"%s","size":%s}' "$REL" "$SIZE" >> "$INVENTORY"
    done
    printf '\n]}\n' >> "$INVENTORY"
    "$INTERNAL/host-tools/package-check" "$STAGE"
    PREVIOUS="$INTERNAL/web/previous"
    rm -rf "$PREVIOUS"
    if [ -d build/web ]; then mv build/web "$PREVIOUS"; fi
    if ! mv "$STAGE" build/web; then [ ! -d "$PREVIOUS" ] || mv "$PREVIOUS" build/web; exit 1; fi
    rm -rf "$PREVIOUS"
    SNAP=$WEB_SNAP; remember web
}
case "$TARGET" in
    all|web|check|serve|inspect|bench|bench-optimizations) build_web;;
esac
if [ "$TARGET" = serve ]; then host_tool server -framework Foundation; fi
if [ "$TARGET" = check ]; then
    host_tool fixtures -framework Foundation
    host_tool server -framework Foundation
    /bin/sh build-support/scripts/check.sh
fi
if [ "$TARGET" = bench ]; then
    "$INTERNAL/host-tools/js-runner" "$INTERNAL/wasm/engine-simd.wasm" tests/benchmark.js
fi
if [ "$TARGET" = bench-optimizations ]; then
    mkdir -p "$INTERNAL/bench" "$INTERNAL/tests/browser"
    for VARIANT in scalar simd; do
        set --
        if [ "$VARIANT" = simd ]; then set -- -msimd128; fi
        cp "$INTERNAL/wasm/engine-$VARIANT.wasm" "$INTERNAL/bench/accurate-$VARIANT.wasm"
        # Experimental only: allow the full fast-math semantics requested by
        # -Ofast. These candidates are never copied into the offline website.
        "$CC" --target=wasm32-unknown-unknown -ffreestanding -fno-builtin -Ofast \
            -Wno-deprecated-ofast -fno-math-errno -std=c11 -Wall -Wextra -Werror "$@" \
            -c web/native/wasm-adapter.c -o "$INTERNAL/bench/fast-$VARIANT.o"
        "$CC" --target=wasm32-unknown-unknown -ffreestanding -fno-builtin -Ofast \
            -Wno-deprecated-ofast -fno-math-errno -std=c11 "$@" \
            -S web/native/wasm-adapter.c -o "$INTERNAL/bench/fast-$VARIANT.s"
        set --
        for NAME in abi_version configure iteration_limit pixel_step render_tile output_address tile_width tile_height; do set -- "$@" -e "$NAME"; done
        "$LINKER" -nostdlib --entry-point= --stack-size=65536 "$@" \
            -o "$INTERNAL/bench/fast-$VARIANT.wasm" "$INTERNAL/bench/fast-$VARIANT.o"
        "$INTERNAL/host-tools/js-runner" "$INTERNAL/bench/fast-$VARIANT.wasm" tests/wasm-smoke.js
    done
    host_tool server -framework Foundation
    cp tests/optimization-benchmark.html "$INTERNAL/tests/browser/optimizations.html"
    printf 'Browser benchmark: serve build on port 8082 and open /internal/tests/browser/optimizations.html\n'
fi
if [ "$TARGET" = inspect ]; then
    printf 'Compiler assembly: build/internal/wasm/engine-{scalar,simd}.s\n'
    printf 'SIMD vector floating-point instructions: '
    /usr/bin/grep -c 'f64x2\.' "$INTERNAL/wasm/engine-simd.s"
    printf 'Function call instructions in the SIMD module:\n'
    /usr/bin/grep '[[:space:]]call[[:space:]]' "$INTERNAL/wasm/engine-simd.s" || printf '(none)\n'
fi
