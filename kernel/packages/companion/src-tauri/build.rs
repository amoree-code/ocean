fn main() {
    // whisper.cpp asks `@available` at run time when the deployment target is older than the SDK
    // (a release build sets 12.0). The helper behind it is in clang's runtime, which rustc does
    // not link by itself.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let clang = std::process::Command::new("xcrun")
            .args(["clang", "--print-resource-dir"])
            .output()
            .expect("xcrun clang --print-resource-dir");
        let dir = String::from_utf8_lossy(&clang.stdout);
        println!("cargo:rustc-link-search={}/lib/darwin", dir.trim());
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
    tauri_build::build()
}
