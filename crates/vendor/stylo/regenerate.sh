#!/usr/bin/env sh
# Regenerate generated/ (PATCHES.md): run upstream's properties/build.py for the servo engine on the published crate,
# in a pinned Python image, and write the two files the build copies into OUT_DIR. Needs Docker, curl and sha256sum.
# After a Stylo bump, set VERSION and SHA256 (the crate's checksum in crates/Cargo.lock) and run this.
set -eu
VERSION=0.26.0
SHA256=202a9a53d71ee689f532dc79e7ebc969a0f33c22718943166c4b552597ba5c78
# Official image, pinned by its multi-arch digest.
PYTHON_IMAGE=python:3.13.11-alpine@sha256:2f607129b1b915a949320bf0c4831a73d1c1b1be663c2b1d8c93aa35a5f44a95
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -sSfL -o "$work/stylo.crate" "https://static.crates.io/crates/stylo/stylo-$VERSION.crate"
echo "$SHA256  $work/stylo.crate" | sha256sum -c - > /dev/null
mkdir "$work/src" "$work/out"
tar xzf "$work/stylo.crate" -C "$work/src" --strip-components=1
# build.py also writes docs four directories above OUT_DIR, so OUT_DIR sits deep enough to keep them in /tmp.
docker run --rm --network none --user "$(id -u):$(id -g)" --volume "$work/src:/stylo:ro" --volume "$work/out:/out" \
    --env PYTHONDONTWRITEBYTECODE=1 --env OUT_DIR=/tmp/a/b/c/out "$PYTHON_IMAGE" \
    sh -c 'python3 /stylo/properties/build.py servo && cp /tmp/a/b/c/out/properties.rs /tmp/a/b/c/out/css-properties.html /out/'
mkdir -p generated
cp "$work/out/properties.rs" "$work/out/css-properties.html" generated/
echo "generated/ written from stylo $VERSION"
