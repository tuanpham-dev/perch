// Downloads ask where to save. Without a handler the WebView saved every
// download straight into ~/Downloads (WebKitGTK, and Windows behind its own
// bubble) with no prompt. The webview asks for a destination synchronously
// on the main thread, so the dialog runs right there: a GTK dialog with its
// own nested loop on Linux (the dialog plugin's blocking call would wait on
// this same thread and hang), rfd's modal panel elsewhere.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::webview::DownloadEvent;
use tauri::{Runtime, Webview};

// The folder the last download went to, offered first next time.
static LAST_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn handle<R: Runtime>(webview: Webview<R>, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let (dir, name) = suggestion(destination);
            match ask(&webview, &dir, &name) {
                Some(path) => {
                    if let Some(parent) = path.parent() {
                        *LAST_DIR.lock().unwrap() = Some(parent.to_path_buf());
                    }
                    *destination = path;
                    true
                }
                // Cancelled: no file, nothing written.
                None => false,
            }
        }
        _ => true,
    }
}

// Where the dialog opens and the name it proposes. The webview's own pick is
// the Downloads folder plus the server's filename, with " (1)" added when that
// name is taken there; the counter is dropped so the dialog shows the real
// name (its overwrite check covers a clash).
fn suggestion(destination: &Path) -> (PathBuf, String) {
    let dir = LAST_DIR
        .lock()
        .unwrap()
        .clone()
        .filter(|d| d.is_dir())
        .or_else(|| destination.parent().map(Path::to_path_buf))
        .or_else(dirs::download_dir)
        .unwrap_or_default();
    let name = destination
        .file_name()
        .map(|n| strip_counter(&n.to_string_lossy()))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "download".into());
    (dir, name)
}

// "report (2).pdf" -> "report.pdf"; anything else is left alone. The webview
// puts the counter before the FIRST dot ("archive (1).tar.gz"), so split there.
fn strip_counter(name: &str) -> String {
    let (stem, ext) = match name.get(1..).and_then(|rest| rest.find('.')) {
        Some(i) => name.split_at(i + 1),
        None => (name, ""),
    };
    if let Some(open) = stem.rfind(" (") {
        let inner = &stem[open + 2..];
        if let Some(digits) = inner.strip_suffix(')') {
            if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
                return format!("{}{ext}", &stem[..open]);
            }
        }
    }
    name.to_string()
}

#[cfg(target_os = "linux")]
fn ask<R: Runtime>(webview: &Webview<R>, dir: &Path, name: &str) -> Option<PathBuf> {
    use gtk::prelude::*;

    let parent = webview.window().gtk_window().ok();
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some("Save File"),
        parent.as_ref(),
        gtk::FileChooserAction::Save,
        &[("_Cancel", gtk::ResponseType::Cancel), ("_Save", gtk::ResponseType::Accept)],
    );
    dialog.set_default_response(gtk::ResponseType::Accept);
    dialog.set_do_overwrite_confirmation(true);
    if dir.is_dir() {
        dialog.set_current_folder(dir);
    }
    dialog.set_current_name(name);
    let chosen = if dialog.run() == gtk::ResponseType::Accept { dialog.filename() } else { None };
    // SAFETY: the dialog is ours and nothing else holds it.
    unsafe { dialog.destroy() };
    chosen
}

#[cfg(not(target_os = "linux"))]
fn ask<R: Runtime>(webview: &Webview<R>, dir: &Path, name: &str) -> Option<PathBuf> {
    let mut dialog = rfd::FileDialog::new().set_title("Save File").set_file_name(name);
    if dir.is_dir() {
        dialog = dialog.set_directory(dir);
    }
    let window = webview.window();
    dialog.set_parent(&window).save_file()
}

#[cfg(test)]
mod tests {
    use super::strip_counter;

    #[test]
    fn strips_only_a_numeric_counter() {
        assert_eq!(strip_counter("report (2).pdf"), "report.pdf");
        assert_eq!(strip_counter("archive (10).tar.gz"), "archive.tar.gz");
        assert_eq!(strip_counter("notes (draft).txt"), "notes (draft).txt");
        assert_eq!(strip_counter("data (3)"), "data");
        assert_eq!(strip_counter(".bashrc"), ".bashrc");
        assert_eq!(strip_counter("plain.txt"), "plain.txt");
    }
}
