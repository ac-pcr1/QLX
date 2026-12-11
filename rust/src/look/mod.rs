//! QLX look engine (Rust port of `src/look/`).
//!
//! Parameters, fixture profiles → DMX, CIE xy gamut, show compile (including FX),
//! resolve stack (home → base → overlays → FX → manual/programmer → GM → safe),
//! playback commands (fire / overlay / fx / release / back / panic / gm / blackout),
//! and a look HTTP server surface.

pub mod params;
pub mod colour;
pub mod profile;
pub mod show;
pub mod fx;
pub mod resolve;
pub mod output;
pub mod engine;
pub mod edit;
pub mod live;
pub mod server;

pub use params::*;
pub use colour::{gamut_of, native_xy, xy_for, xy_to_cct, cct_to_xy, hs_to_xy, xy_to_hs};
pub use profile::{bicolour_split, kelvin_rgb, hsv_rgb, norm_mode, render_fixture, slot_home, Mode, Slot};
pub use show::{load_show, load_show_file, Show, ShowLoad};
pub use fx::{apply_fx, compile_fx, shape_at, FxDef, FxInst};
pub use resolve::{resolve, resolve_space, home_state, look_target, base_state};
pub use output::{all_frames, space_frames};
pub use engine::LookEngine;
pub use server::{LookServer, LookServerOpts, start_look_server};

#[cfg(test)]
mod tests;
#[cfg(test)]
mod colour_tests;
#[cfg(test)]
mod fx_tests;
#[cfg(test)]
mod server_tests;
