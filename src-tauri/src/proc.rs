//! Helper process spawning without console-window flashes.
//!
//! On Windows, spawning a console program (`reg`, `cmd`, …) from a GUI
//! app pops a Command Prompt window unless CREATE_NO_WINDOW is set —
//! the owner saw prompt windows glitching in and out. Every helper
//! spawn in Vespera goes through here so none of them flash a console.

use std::ffi::OsStr;
use std::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn hidden_command<S: AsRef<OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}
