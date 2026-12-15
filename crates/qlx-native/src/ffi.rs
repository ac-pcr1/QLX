//! C ABI used by a future Swift host. No Rust layout crosses the boundary.
use crate::profile::describe_mode;
use std::ffi::{c_char, CStr, CString};
use std::{panic::catch_unwind, ptr};

/// Inspect a NUL-terminated UTF-8 JSON mode; the caller frees the result using
/// `qlx_profile_free`. Null output means invalid input or an internal failure.
///
/// # Safety
/// `input` must be null or a readable, NUL-terminated C string for this call.
#[no_mangle]
pub unsafe extern "C" fn qlx_profile_describe_json(input: *const c_char) -> *mut c_char {
    if input.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        // SAFETY: required by the caller; the bytes are used only during this call.
        let bytes = unsafe { CStr::from_ptr(input) }.to_bytes();
        let raw = serde_json::from_slice(bytes).ok()?;
        let result = serde_json::to_vec(&describe_mode(&raw, "mode")).ok()?;
        Some(CString::new(result).ok()?.into_raw())
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// `output` must be null or a still-owned pointer returned by
/// `qlx_profile_describe_json`; the caller must not modify the bytes.
#[no_mangle]
pub unsafe extern "C" fn qlx_profile_free(output: *mut c_char) {
    if !output.is_null() {
        // SAFETY: required by the caller; this is the matching Rust allocator.
        drop(unsafe { CString::from_raw(output) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn c_abi_distinguishes_invalid_json_from_reported_mode_issues() {
        let inspect = |input: &CStr| {
            let output = unsafe { qlx_profile_describe_json(input.as_ptr()) };
            if output.is_null() {
                return None;
            }
            let result =
                serde_json::from_slice::<Value>(unsafe { CStr::from_ptr(output) }.to_bytes());
            unsafe { qlx_profile_free(output) };
            Some(result.unwrap())
        };
        assert!(inspect(c"{").is_none());
        assert!(unsafe { qlx_profile_describe_json(ptr::null()) }.is_null());
        unsafe { qlx_profile_free(ptr::null_mut()) };
        assert_eq!(
            inspect(c"null").unwrap()["issues"][0]["code"],
            "mode-object"
        );
        let view = inspect(c"{\"slots\":[{\"param\":\"cct\",\"ch\":1,\"bits\":16}]}").unwrap();
        assert_eq!(view["slots"][1]["role"], "fine");
        assert_eq!(view["slots"][1]["mappings"][0]["unit"], "K");
    }
}
