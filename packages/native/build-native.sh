#!/usr/bin/env sh
# Build the native renderer (crates/pdf-ffi) into its platform package, packages/native-<target>/pdflapas_native.<ext>
# (.so, .dylib or .dll, bun:ffi's suffix), where src/bun.ts loads it from (the workspace links every platform
# package, as an install links the matching one).
#   npm run build:native                    this host's target (linux-x64-gnu, linux-arm64-gnu, darwin-arm64,
#                                           darwin-x64 or win32-x64-msvc; on Windows from Git Bash)
#   npm run build:native linux-x64-musl     a musl target, in the pinned Alpine Rust image (RUST_MUSL_IMAGE)
# No cross-compiling: the target's CPU must be this host's, so CI builds each target on a runner of its CPU.
# Host targets use the toolchain from rust-toolchain.toml, through scripts/with-rust.sh.
set -eu
cd "$(dirname "$0")/../.."
. crates/wasm-toolchain.env
musl=
case "$(uname -sm)" in
    "Linux x86_64") host=linux-x64-gnu musl=linux-x64-musl ;;
    "Linux aarch64") host=linux-arm64-gnu musl=linux-arm64-musl ;;
    "Darwin arm64") host=darwin-arm64 ;;
    "Darwin x86_64") host=darwin-x64 ;;
    MINGW64_NT*" x86_64" | MSYS_NT*" x86_64") host=win32-x64-msvc ;;
    *)
        echo "build:native builds linux x64 and arm64, darwin arm64 and x64, and windows x64 only; this host is $(uname -sm)" >&2
        exit 1
        ;;
esac
target=${1:-$host}
if [ "$target" != "$host" ] && [ "$target" != "${musl:-$host}" ]; then
    echo "build:native cannot build $target on this host; use $host${musl:+ or $musl}" >&2
    exit 1
fi
root=$PWD
cargo_build="cargo build --manifest-path crates/Cargo.toml -p pdf-ffi --profile native --locked"
case "$target" in
    linux-*-gnu | darwin-*)
        # Panic messages embed source paths: remap them as packages/wasm/build-wasm.sh does.
        RUSTFLAGS="--remap-path-prefix=$root=/pdflapas --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
        export RUSTFLAGS
        sh scripts/with-rust.sh $cargo_build
        built=crates/target/native/libpdflapas_native.so
        [ "${target#darwin-}" = "$target" ] || built=crates/target/native/libpdflapas_native.dylib
        ;;
    win32-*)
        # rustc sees Windows paths, not Git Bash's. A static MSVC runtime spares users the Visual C++ Redistributable.
        RUSTFLAGS="--remap-path-prefix=$(cygpath -w "$root")=/pdflapas --remap-path-prefix=$(cygpath -w "${CARGO_HOME:-$HOME/.cargo}")=/cargo -C target-feature=+crt-static"
        export RUSTFLAGS
        sh scripts/with-rust.sh $cargo_build
        built=crates/target/native/pdflapas_native.dll
        ;;
    *-musl)
        # Alpine's host target is musl. Rust links musl statically by default, and a cdylib cannot be: -crt-static
        # links musl's libc.so, which Bun on Alpine has loaded already. Its own target dir keeps the glibc build's cache.
        # RUSTUP_TOOLCHAIN names the pinned compiler, so an image without it fails instead of building with another.
        # Stylo's build script runs Python to generate its property code, and the Alpine Rust image has none. The exact
        # version keeps the build reproducible; when Alpine replaces it in the image's branch the build fails, and the
        # pin takes the version `apk policy python3` lists in that image.
        mkdir -p crates/target
        image=pdflapas-musl-build:$(printf '%s' "$RUST_MUSL_IMAGE" | sha256sum | cut -c1-12)
        printf 'FROM %s\nRUN apk add --no-cache python3=3.12.16-r0\n' "$RUST_MUSL_IMAGE" | docker build -q -t "$image" - > /dev/null
        docker run --rm --user "$(id -u):$(id -g)" --volume "$root:/src" --workdir /src \
            --env HOME=/tmp --env CARGO_HOME=/src/crates/target/docker-cargo-home --env CARGO_TARGET_DIR=/src/crates/target/musl \
            --env RUSTUP_TOOLCHAIN="$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)" \
            --env RUSTFLAGS="-C target-feature=-crt-static --remap-path-prefix=/src=/pdflapas --remap-path-prefix=/src/crates/target/docker-cargo-home=/cargo" \
            "$image" $cargo_build
        built=crates/target/musl/native/libpdflapas_native.so
        ;;
esac
library=packages/native-$target/pdflapas_native.${built##*.}
cp "$built" "$library"
echo "$library $(wc -c < "$library" | tr -d ' ') B"
