//! Errors of the Jellyfin API client.

use std::fmt;

/// Why a Jellyfin API call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    /// The server address is not a usable http(s) URL.
    InvalidUrl(String),
    /// The server is older than the minimum supported version.
    UnsupportedServer(String),
    /// An identifier contains characters that are not allowed in an id.
    InvalidId(String),
    /// The server could not be reached, or the connection broke.
    Network(String),
    /// Wrong credentials, or the access token was revoked.
    Unauthorized,
    /// The server answered with an unexpected HTTP status.
    Http(u16),
    /// The server answered with a body this client does not understand.
    Decode(String),
    /// The item has nothing playable.
    NotPlayable,
}

impl fmt::Display for ApiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ApiError::InvalidUrl(url) => write!(formatter, "Invalid server address: {url}"),
            ApiError::UnsupportedServer(version) => write!(
                formatter,
                "Jellyfin {version} is too old. Gellyfin needs Jellyfin 10.9 or newer."
            ),
            ApiError::InvalidId(id) => write!(formatter, "Invalid identifier: {id}"),
            ApiError::Network(reason) => write!(formatter, "Cannot reach the server: {reason}"),
            ApiError::Unauthorized => write!(formatter, "Wrong user name or password."),
            ApiError::Http(status) => write!(formatter, "The server answered HTTP {status}."),
            ApiError::Decode(reason) => write!(formatter, "Unexpected server answer: {reason}"),
            ApiError::NotPlayable => write!(formatter, "This item has no playable media."),
        }
    }
}

impl std::error::Error for ApiError {}
