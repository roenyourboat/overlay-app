#![allow(unused_imports)]
#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

#[cfg(target_os = "windows")]
use windows::{
    Win32::Foundation::{BOOL, HWND},
    Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HookProc, SetWindowsHookExW,
        WH_KEYBOARD_LL, KBDLLHOOKSTRUCT, VK_SPACE, VK_ESCAPE,
    },
    Win32::System::Console::{GetConsoleCP, GetConsoleOutputCP},
};

use tauri::{Manager, AppHandle};

pub static SHOW_OVERLAY: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "windows")]
unsafe extern "system" fn keyboard_hook_proc(_code: i32, _key_scan_code: usize, _dw_flags: u32) -> BOOL {
    if (_dw_flags & 0x0001) != 0 {
        // Only handle physical key events
        unsafe {
            if GetConsoleOutputCP().as_ref() == GetConsoleCP().as_ref() {
                let mut keystroke = KBDLLHOOKSTRUCT::default();
                std::ptr::copy_nonoverlapping(
                    _key_scan_code as *const u8,
                    &mut keystroke as *mut _ as *mut u8,
                    std::mem::size_of::<KBDLLHOOKSTRUCT>(),
                );

                if keystroke.vk == VK_SPACE as usize {
                    SHOW_OVERLAY.store(true, Ordering::SeqCst);
                } else if keystroke.vk == VK_ESCAPE as usize {
                    SHOW_OVERLAY.store(false, Ordering::SeqCst);
                }
            }
        }
    }
    
    unsafe { CallNextHookEx(std::ptr::null_mut(), _code, _key_scan_code, _dw_flags) }
}

#[cfg(target_os = "windows")]
pub fn start(app_handle: AppHandle) {
    let hook = SetWindowsHookExW(
        WH_KEYBOARD_LL,
        keyboard_hook_proc as HookProc,
        std::ptr::null_mut(),
        0,
    );
    
    if hook.is_ok() {
        std::thread::spawn(move || {
            let _guard = app_handle.clone();
            
            while SHOW_OVERLAY.load(Ordering::SeqCst) {
                if let Some(overlay) = _guard.get_webview_window("overlay") {
                    overlay.show().ok();
                    overlay.set_focus().ok();
                }
                
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        });
    }
}
