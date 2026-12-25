/**
 * build.rs — embeds the Windows resources (application manifest, icon,
 * version info) via tauri_build.
 */
fn main() {
    // Embed the Windows resources: application manifest (Common-Controls v6 —
    // required because the dialog stack imports TaskDialogIndirect from
    // comctl32 v6), icon and version info. Without this call the exe has no
    // manifest, Windows loads comctl32 v5, and the app dies at startup with
    // "The procedure entry point TaskDialogIndirect could not be located".
    tauri_build::build();

}
