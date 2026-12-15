//! The Q-LX command line. One line of text becomes zero or more `{op, ...}` commands, exactly as
//! `src/look/cli/parse.js` in qlx-dev does (that file is the reference; `tools/` has the parity checks).
//!
//! Everything works on `serde_json::Value`: the show is the compiled show (what the panel's `compileShow` gives), the
//! commands and results are the same JSON the panel and the engine already use. `wasm.rs` exposes `parse` to the
//! browser; the server calls [`parse::parse`] directly.

pub mod aliases;
pub mod help;
pub mod pages;
pub mod parse;
pub mod preview;
pub mod print;
pub mod targets;
pub mod token;
pub mod util;
#[cfg(target_arch = "wasm32")]
pub mod wasm;
