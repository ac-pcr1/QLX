//! Native QLX fixture-mode inspection and Patch review/apply.
//! Profile inspection stays read-only. Patch apply mutates show documents only
//! after an explicit confirmed review; it never drives sACN.

pub mod patch;
pub mod profile;

mod ffi;
