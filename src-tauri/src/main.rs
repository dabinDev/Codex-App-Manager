#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Retain the configured service in optimized PE files, independent of URL literals in features.
    #[cfg(windows)]
    std::hint::black_box(concat!(
        "CAM_SERVICE_V1=",
        env!("BRAND_SERVICE_BASE_URL"),
        "\0"
    ));
    codex_app_manager_lib::run()
}
