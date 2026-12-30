//! The Rust CLI of the binary conformance test.

use incur::{Error, Parser};
use serde::Serialize;

/// Jumps between lily pads.
#[derive(Parser)]
#[incur(name = "frog", version)]
enum Frog {
    /// Jump to a lily pad
    Jump {
        /// Lily pad to reach
        #[incur(arg)]
        pad: String,
        /// Jump higher
        #[incur(alias = 'H')]
        high: Option<bool>,
    },
    /// Sink a lily pad
    Sink,
}

#[derive(Serialize)]
struct Jumped {
    pad: String,
    height: u32,
}

fn main() {
    Frog::serve(|command, _| match command {
        Frog::Jump { pad, high } => Ok(Jumped {
            pad,
            height: if high == Some(true) { 9 } else { 3 },
        }),
        Frog::Sink => Err(Error::new("SUNK", "The lily pad sank")
            .hint("Try another one.")
            .exit_code(3)),
    });
}
