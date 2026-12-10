//! QLX look engine (Rust port of `src/look/`).
//!
//! Milestone slice: parameters, fixture profiles → DMX, show compile, resolve stack
//! (home → base → overlays → manual/programmer → GM → safe), and playback commands
//! (fire / overlay / release / back / panic / gm / blackout). FX waves/chases and
//! CIE xy gamut mapping remain Node-only for now.

pub mod params;
pub mod profile;
pub mod show;
pub mod resolve;
pub mod output;
pub mod engine;

pub use params::*;
pub use profile::{bicolour_split, kelvin_rgb, hsv_rgb, norm_mode, render_fixture, slot_home, Mode, Slot};
pub use show::{load_show, load_show_file, Show, ShowLoad};
pub use resolve::{resolve, resolve_space, home_state, look_target, base_state};
pub use output::{all_frames, space_frames};
pub use engine::LookEngine;

#[cfg(test)]
mod tests;
