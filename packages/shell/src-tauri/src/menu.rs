//! The desktop menu bar, on macOS, Windows and Linux.
//!
//! Tauri's default menu carries no Reload, and its stock "close window" item takes Cmd+W, which the
//! dashboard needs for "close tab". Here the tab commands (and the palette's single-key commands) are menu items with the browser's accelerators
//! (`shortcuts.rs`), and closing the window moves to Cmd/Ctrl+Shift+W. A menu activation reaches the page
//! as an event, so the page runs the one action whichever way the key arrived.

use tauri::menu::{
    AboutMetadata, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu, SubmenuBuilder,
};
use tauri::{AppHandle, Runtime, WebviewWindow};

use crate::shortcuts::{self, MenuShortcut};

const RELOAD: &str = "reload";
const CLOSE_WINDOW: &str = "close-window";

pub fn install<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) -> tauri::Result<()> {
    app.set_menu(build(app)?)?;
    let target = window.clone();
    app.on_menu_event(move |_app, event| {
        let id = event.id().as_ref();
        if id == RELOAD {
            run(&target, "window.location.reload()");
        } else if id == CLOSE_WINDOW {
            if let Err(error) = target.close() {
                eprintln!("The window could not be closed: {error}");
            }
        } else if let Some(shortcut) = shortcuts::shortcut_for_menu_id(id) {
            run(&target, &shortcuts::dispatch_script(shortcut));
        }
    });

    Ok(())
}

/// Windows and Linux draw a menu bar inside the window, which would sit above the page's own top row
/// (window_chrome.rs). macOS keeps its menu bar at the top of the screen, outside the window.
///
/// A hidden menu bar does not keep its accelerators on GTK (checked: Close Window's key does nothing with
/// the bar hidden and closes the window with it shown). So the keys the page does not already bind for
/// itself, Reload and Close Window, are answered by the page where the bar is hidden
/// (`window-chrome.ts`, `windowKeyAction`); the tab keys are the page's own (`shortcuts.rs`).
///
/// Called when the page has loaded, not when the menu is installed: showing the window shows
/// everything in it, the hidden bar included, and the window is shown after the menu is set.
#[cfg(not(target_os = "macos"))]
pub fn hide_bar<R: Runtime>(window: &tauri::Window<R>) {
    if let Err(error) = window.hide_menu() {
        eprintln!("The window's menu bar could not be hidden: {error}");
    }
}

fn run<R: Runtime>(window: &WebviewWindow<R>, script: &str) {
    if let Err(error) = window.eval(script) {
        eprintln!("The page could not be reached: {error}");
    }
}

fn command_item<R: Runtime>(app: &AppHandle<R>, id: &str) -> tauri::Result<MenuItem<R>> {
    let shortcut: &MenuShortcut = shortcuts::MENU_SHORTCUTS
        .iter()
        .find(|candidate| candidate.id == id)
        .expect("a shortcut the menu lists exists");
    MenuItem::with_id(
        app,
        shortcuts::menu_id(shortcut),
        shortcut.label,
        true,
        shortcuts::accelerator_here(shortcut),
    )
}

fn file_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let close_window = MenuItem::with_id(
        app,
        CLOSE_WINDOW,
        "Close Window",
        true,
        Some("CmdOrCtrl+Shift+W"),
    )?;
    let mut builder = SubmenuBuilder::new(app, "File")
        .item(&command_item(app, shortcuts::NEW_TAB)?)
        .item(&command_item(app, shortcuts::REOPEN_TAB)?)
        .separator()
        .item(&command_item(app, shortcuts::CLOSE_TAB)?)
        .item(&command_item(app, shortcuts::CLOSE_ALL_TABS)?)
        .item(&command_item(app, shortcuts::CLOSE_OTHER_TABS)?)
        .item(&close_window);
    // macOS keeps Settings and Quit in the application menu; the others have no such menu, so they live here.
    if !cfg!(target_os = "macos") {
        builder = builder
            .separator()
            .item(&command_item(app, shortcuts::OPEN_SETTINGS)?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, None)?);
    }
    builder.build()
}

fn tabs_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let mut builder = SubmenuBuilder::new(app, "Tabs")
        .item(&command_item(app, "next-tab-ctrl")?)
        .item(&command_item(app, "prev-tab-ctrl")?)
        .separator();
    for shortcut in shortcuts::MENU_SHORTCUTS
        .iter()
        .filter(|shortcut| shortcut.id.starts_with("go-"))
    {
        builder = builder.item(&command_item(app, shortcut.id)?);
    }
    builder.build()
}

fn edit_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )
}

fn view_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    SubmenuBuilder::new(app, "View")
        .item(&command_item(app, shortcuts::SHOW_COMMANDS)?)
        .item(&command_item(app, shortcuts::QUICK_OPEN)?)
        .separator()
        .item(&command_item(app, shortcuts::TOGGLE_SIDEBAR)?)
        .item(&command_item(app, shortcuts::SPLIT_RIGHT)?)
        .separator()
        .item(&MenuItem::with_id(app, RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, None)?)
        .build()
}

fn window_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )
}

#[cfg(target_os = "macos")]
fn application_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    Submenu::with_items(
        app,
        "Hundredfold",
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(AboutMetadata::default()))?,
            &PredefinedMenuItem::separator(app)?,
            &command_item(app, shortcuts::OPEN_SETTINGS)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )
}

fn help_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let builder = SubmenuBuilder::new(app, "Help").item(&command_item(app, shortcuts::KEYBOARD_SHORTCUTS)?);
    // macOS keeps About in the application menu.
    #[cfg(not(target_os = "macos"))]
    let builder = builder
        .separator()
        .item(&PredefinedMenuItem::about(app, None, Some(AboutMetadata::default()))?);
    builder.build()
}

fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let mut items: Vec<MenuItemKind<R>> = Vec::new();
    #[cfg(target_os = "macos")]
    items.push(MenuItemKind::Submenu(application_menu(app)?));
    items.push(MenuItemKind::Submenu(file_menu(app)?));
    items.push(MenuItemKind::Submenu(edit_menu(app)?));
    items.push(MenuItemKind::Submenu(view_menu(app)?));
    items.push(MenuItemKind::Submenu(tabs_menu(app)?));
    items.push(MenuItemKind::Submenu(window_menu(app)?));
    items.push(MenuItemKind::Submenu(help_menu(app)?));

    let refs: Vec<&dyn tauri::menu::IsMenuItem<R>> = items
        .iter()
        .map(|item| item as &dyn tauri::menu::IsMenuItem<R>)
        .collect();
    Menu::with_items(app, &refs)
}
