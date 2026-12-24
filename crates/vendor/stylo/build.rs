/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Patched: copies the property code properties/build.py generated once (generated/, see PATCHES.md) instead of
// running Python. Only the servo engine is supported.
use std::{env, fs, path::Path};

fn main() {
    assert!(cfg!(feature = "servo") && !cfg!(feature = "gecko"), "this stylo copy builds the servo engine only");
    let out_dir = env::var("OUT_DIR").unwrap();
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=generated");
    println!("cargo:out_dir={out_dir}");
    for name in ["properties.rs", "css-properties.html"] {
        fs::copy(Path::new("generated").join(name), Path::new(&out_dir).join(name)).unwrap();
    }
}
