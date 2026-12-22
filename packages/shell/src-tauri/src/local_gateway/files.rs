//! Reading files something else may have written. A gateway's home can be shared with a container, and a pipe,
//! a device or an endless file planted there must not hold the app or fill its memory.

use std::{
    fs::{File, OpenOptions},
    io::Read,
    path::Path,
};

/// Far more than any of these files holds.
const MAX_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Links {
    /// A person may keep a config elsewhere and link to it.
    Follow,
    Refuse,
}

/// Opens `file` only if what was opened is a regular file. The handle is what is checked, not the name.
pub fn open_regular(file: &Path, links: Links) -> Option<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Without O_NONBLOCK, opening a pipe waits for its writer.
        let refuse = if links == Links::Refuse { libc::O_NOFOLLOW } else { 0 };
        options.custom_flags(libc::O_NONBLOCK | refuse);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Opens a link itself, which is then not a regular file.
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        if links == Links::Refuse {
            options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
    }
    let file = options.open(file).ok()?;
    file.metadata().ok()?.is_file().then_some(file)
}

/// The text of a regular file of a sane size.
pub fn read_text(file: &Path, links: Links) -> Option<String> {
    let mut text = String::new();
    let read = open_regular(file, links)?.take(MAX_BYTES + 1).read_to_string(&mut text).ok()?;
    (read as u64 <= MAX_BYTES).then_some(text)
}

pub fn read_json(file: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&read_text(file, Links::Follow)?).ok()
}
