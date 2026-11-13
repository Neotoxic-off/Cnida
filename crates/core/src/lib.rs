//! Gellyfin core: typed Jellyfin API client and playback logic. No UI, no native player.

pub mod client;
pub mod error;
pub mod models;

pub use client::{Device, PlaybackEvent, SavedSession, Server, Session};
pub use error::ApiError;
