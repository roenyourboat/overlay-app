#[cfg(target_os = "windows")]
use windows::{
    Win32::Foundation::{HWND},
    Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE, SetWindowLongW, SetWindowPosW, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOPOSITION, SWP_NOZORDER},
};

#[cfg(target_os = "windows")]
pub fn apply_overlay_styles(hwnd: isize) {
    let raw_ptr = unsafe { HWND(hwnd.0 as *mut std::ffi::c_void).0 };
    
    let ex_style = unsafe { GetWindowLongW(raw_ptr, GWL_EXSTYLE).unwrap() };
    
    // Clear WS_EX_APPWINDOW (0x00000080)
    let mut new_ex_style = ex_style & !0x00000080;
    
    // Set WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
    new_ex_style |= 0x00010000 | 0x00000020 | 0x00000080 | 0x00080000;
    
    unsafe {
        SetWindowLongW(raw_ptr, GWL_EXSTYLE, new_ex_style);
        
        SetWindowPosW(
            raw_ptr,
            HWND_TOPMOST,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOPOSITION | SWP_NOZORDER,
        );
    }
}
