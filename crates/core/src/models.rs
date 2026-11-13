//! Data types. They deserialize from Jellyfin's PascalCase JSON and serialize to the
//! camelCase JSON the UI consumes, so one definition serves both sides.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Jellyfin measures time in ticks of 100 nanoseconds.
const TICKS_PER_SECOND: f64 = 10_000_000.0;

/// Converts Jellyfin ticks to seconds.
pub fn ticks_to_seconds(ticks: i64) -> f64 {
    ticks as f64 / TICKS_PER_SECOND
}

/// Converts seconds to Jellyfin ticks. Negative and non-finite positions become zero.
pub fn seconds_to_ticks(seconds: f64) -> i64 {
    if seconds.is_finite() && seconds > 0.0 {
        (seconds * TICKS_PER_SECOND) as i64
    } else {
        0
    }
}

/// Public facts about a server, available before login.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
pub struct PublicInfo {
    /// Display name chosen by the server admin.
    #[serde(default)]
    pub server_name: String,
    /// Server version, such as `10.10.3`.
    pub version: String,
}

/// What the UI knows about the signed-in session. Never contains the access token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    /// Base URL of the server, without trailing slash.
    pub server_url: String,
    /// Display name of the server.
    pub server_name: String,
    /// Display name of the signed-in user.
    pub user_name: String,
}

/// The item types Gellyfin handles. Everything else is `Other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
pub enum ItemKind {
    /// A film.
    Movie,
    /// A show, containing seasons.
    Series,
    /// A season, containing episodes.
    Season,
    /// One episode of a show.
    Episode,
    /// A standalone video (home videos, music videos).
    Video,
    /// A library, as listed on the home screen.
    CollectionFolder,
    /// Any type this client does not handle.
    #[default]
    #[serde(other)]
    Other,
}

/// Per-user state of an item.
#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize, Serialize)]
#[serde(
    default,
    rename_all(deserialize = "PascalCase", serialize = "camelCase")
)]
pub struct UserData {
    /// Where playback stopped, in ticks. Zero when not started or finished.
    pub playback_position_ticks: i64,
    /// Whether the item was watched to the end.
    pub played: bool,
    /// Whether the user marked the item as favorite.
    pub is_favorite: bool,
    /// How much was watched, 0 to 100.
    pub played_percentage: Option<f64>,
}

/// A library, movie, show, season or episode.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
pub struct MediaItem {
    /// Server-side identifier.
    pub id: String,
    /// Display name.
    #[serde(default)]
    pub name: String,
    /// Item type.
    #[serde(rename(deserialize = "Type"), default)]
    pub kind: ItemKind,
    /// Synopsis.
    pub overview: Option<String>,
    /// Release year.
    pub production_year: Option<i32>,
    /// Duration in ticks.
    pub run_time_ticks: Option<i64>,
    /// Name of the show, for seasons and episodes.
    pub series_name: Option<String>,
    /// Id of the show, for seasons and episodes.
    pub series_id: Option<String>,
    /// Id of the season, for episodes.
    pub season_id: Option<String>,
    /// Episode or season number.
    pub index_number: Option<i32>,
    /// Season number, for episodes.
    pub parent_index_number: Option<i32>,
    /// Library type (`movies`, `tvshows`, ...), for libraries.
    pub collection_type: Option<String>,
    /// Community rating, 0 to 10.
    pub community_rating: Option<f32>,
    /// Age rating, such as `PG-13`.
    pub official_rating: Option<String>,
    /// Image tags by image type; a tag exists only when the image exists.
    #[serde(default)]
    pub image_tags: BTreeMap<String, String>,
    /// Backdrop image tags.
    #[serde(default)]
    pub backdrop_image_tags: Vec<String>,
    /// Genre names.
    #[serde(default)]
    pub genres: Vec<String>,
    /// Marketing taglines.
    #[serde(default)]
    pub taglines: Vec<String>,
    /// Per-user state.
    #[serde(default)]
    pub user_data: UserData,
}

/// One page of a list of items.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
pub struct ItemsPage {
    /// The items of this page.
    #[serde(default)]
    pub items: Vec<MediaItem>,
    /// Number of items across all pages.
    #[serde(default)]
    pub total_record_count: u32,
}

/// Watch time attributed to one genre.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreStat {
    /// Genre name.
    pub name: String,
    /// Number of watched items of this genre.
    pub count: u32,
    /// Their total duration in ticks.
    pub ticks: i64,
}

/// What the user has watched, added up.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchStats {
    /// Number of watched movies and standalone videos.
    pub movie_count: u32,
    /// Number of watched episodes.
    pub episode_count: u32,
    /// Total duration of the watched movies, in ticks.
    pub movie_ticks: i64,
    /// Total duration of the watched episodes, in ticks.
    pub episode_ticks: i64,
    /// Total duration of everything watched, in ticks.
    pub total_ticks: i64,
    /// The genres with the most watch time, largest first.
    pub genres: Vec<GenreStat>,
    /// The longest watched movies, longest first.
    pub longest: Vec<MediaItem>,
}

impl WatchStats {
    const TOP_GENRES: usize = 8;
    const TOP_MOVIES: usize = 6;

    /// Adds up watched items. Items of other kinds, and unknown durations, count for nothing.
    pub fn from_items(items: Vec<MediaItem>) -> WatchStats {
        let mut stats: WatchStats = WatchStats {
            movie_count: 0,
            episode_count: 0,
            movie_ticks: 0,
            episode_ticks: 0,
            total_ticks: 0,
            genres: Vec::new(),
            longest: Vec::new(),
        };
        let mut by_genre: BTreeMap<String, (u32, i64)> = BTreeMap::new();
        for item in items {
            let ticks: i64 = item.run_time_ticks.unwrap_or(0).max(0);
            match item.kind {
                ItemKind::Movie | ItemKind::Video => {
                    stats.movie_count += 1;
                    stats.movie_ticks = stats.movie_ticks.saturating_add(ticks);
                }
                ItemKind::Episode => {
                    stats.episode_count += 1;
                    stats.episode_ticks = stats.episode_ticks.saturating_add(ticks);
                }
                _ => continue,
            }
            for genre in &item.genres {
                let entry: &mut (u32, i64) = by_genre.entry(genre.clone()).or_insert((0, 0));
                entry.0 += 1;
                entry.1 = entry.1.saturating_add(ticks);
            }
            if item.kind == ItemKind::Movie {
                stats.longest.push(item);
            }
        }
        stats.total_ticks = stats.movie_ticks.saturating_add(stats.episode_ticks);
        stats.genres = by_genre
            .into_iter()
            .map(
                |(name, (count, ticks)): (String, (u32, i64))| -> GenreStat {
                    GenreStat { name, count, ticks }
                },
            )
            .collect();
        // The sort is stable and the map alphabetical: ties come out in a fixed order.
        stats
            .genres
            .sort_by_key(|genre: &GenreStat| -> std::cmp::Reverse<i64> {
                std::cmp::Reverse(genre.ticks)
            });
        stats.genres.truncate(WatchStats::TOP_GENRES);
        stats
            .longest
            .sort_by_key(|movie: &MediaItem| -> std::cmp::Reverse<i64> {
                std::cmp::Reverse(movie.run_time_ticks.unwrap_or(0))
            });
        stats.longest.truncate(WatchStats::TOP_MOVIES);
        stats
    }

    /// Whole hours watched.
    pub fn total_hours(&self) -> u64 {
        (ticks_to_seconds(self.total_ticks) / 3600.0) as u64
    }
}

/// A subtitle file that lives outside the video container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalSubtitle {
    /// Where the player downloads it.
    pub url: String,
    /// Display title.
    pub title: String,
    /// Language code, when known.
    pub language: Option<String>,
}

/// Everything the player needs to play one item and report on it.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaybackPlan {
    /// The item being played.
    pub item_id: String,
    /// The chosen media source of that item.
    pub media_source_id: String,
    /// Server-side identifier of this playback.
    pub play_session_id: String,
    /// URL of the original file, streamed without transcoding.
    pub stream_url: String,
    /// Subtitle files to load next to the stream.
    pub external_subtitles: Vec<ExternalSubtitle>,
    /// Where to start, in seconds.
    pub start_seconds: f64,
    /// Title shown by the player.
    pub title: String,
    /// Name of the movie, or of the show for an episode.
    pub headline: String,
    /// Episode code and name, or the release year.
    pub detail: Option<String>,
    /// URL of the poster, when the item has one.
    pub poster_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct AuthResponse {
    pub user: AuthUser,
    pub access_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct AuthUser {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct PlaybackInfo {
    #[serde(default)]
    pub media_sources: Vec<MediaSource>,
    #[serde(default)]
    pub play_session_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct MediaSource {
    pub id: String,
    #[serde(default)]
    pub media_streams: Vec<MediaStream>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct MediaStream {
    #[serde(rename = "Type", default)]
    pub kind: String,
    #[serde(default)]
    pub index: i32,
    #[serde(default)]
    pub is_external: bool,
    pub codec: Option<String>,
    pub language: Option<String>,
    pub display_title: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_round_trip() {
        assert_eq!(ticks_to_seconds(15_000_000), 1.5);
        assert_eq!(seconds_to_ticks(1.5), 15_000_000);
    }

    #[test]
    fn bad_positions_become_zero_ticks() {
        assert_eq!(seconds_to_ticks(-3.0), 0);
        assert_eq!(seconds_to_ticks(f64::NAN), 0);
        assert_eq!(seconds_to_ticks(f64::INFINITY), 0);
    }

    #[test]
    fn item_reads_pascal_case_and_writes_camel_case() {
        let json: &str = r#"{
            "Id": "abc", "Name": "Alien", "Type": "Movie", "ProductionYear": 1979,
            "RunTimeTicks": 70200000000, "ImageTags": {"Primary": "t1"},
            "UserData": {"PlaybackPositionTicks": 600000000, "IsFavorite": true}
        }"#;
        let item: MediaItem = serde_json::from_str(json).unwrap();
        assert_eq!(item.kind, ItemKind::Movie);
        assert_eq!(item.production_year, Some(1979));
        assert!(item.user_data.is_favorite);
        assert!(!item.user_data.played);

        let out: serde_json::Value = serde_json::to_value(&item).unwrap();
        assert_eq!(out["kind"], "Movie");
        assert_eq!(out["runTimeTicks"], 70_200_000_000_i64);
        assert_eq!(out["imageTags"]["Primary"], "t1");
        assert_eq!(out["userData"]["playbackPositionTicks"], 600_000_000);
    }

    fn watched(id: &str, kind: &str, hours: f64, genres: &[&str]) -> MediaItem {
        let json: serde_json::Value = serde_json::json!({
            "Id": id, "Type": kind, "Genres": genres,
            "RunTimeTicks": seconds_to_ticks(hours * 3600.0),
        });
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn watch_stats_add_up_movies_and_episodes() {
        let stats: WatchStats = WatchStats::from_items(vec![
            watched("m1", "Movie", 2.0, &["Horror", "Thriller"]),
            watched("m2", "Movie", 3.0, &["Thriller"]),
            watched("e1", "Episode", 0.75, &["Drama"]),
            watched("e2", "Episode", 0.75, &[]),
            watched("s1", "Series", 99.0, &["Drama"]),
            serde_json::from_str(r#"{"Id": "m3", "Type": "Movie"}"#).unwrap(),
        ]);
        assert_eq!((stats.movie_count, stats.episode_count), (3, 2));
        assert_eq!(ticks_to_seconds(stats.movie_ticks), 5.0 * 3600.0);
        assert_eq!(ticks_to_seconds(stats.episode_ticks), 1.5 * 3600.0);
        assert_eq!(stats.total_hours(), 6);
        let genres: Vec<(&str, u32)> = stats
            .genres
            .iter()
            .map(|genre: &GenreStat| -> (&str, u32) { (genre.name.as_str(), genre.count) })
            .collect();
        assert_eq!(genres, [("Thriller", 2), ("Horror", 1), ("Drama", 1)]);
        let longest: Vec<&str> = stats
            .longest
            .iter()
            .map(|movie: &MediaItem| -> &str { movie.id.as_str() })
            .collect();
        assert_eq!(longest, ["m2", "m1", "m3"]);
    }

    #[test]
    fn watch_stats_of_nothing_are_zero() {
        let stats: WatchStats = WatchStats::from_items(Vec::new());
        assert_eq!(stats.total_hours(), 0);
        assert!(stats.genres.is_empty() && stats.longest.is_empty());
    }

    #[test]
    fn unknown_kind_and_missing_fields_are_tolerated() {
        let item: MediaItem = serde_json::from_str(r#"{"Id": "x", "Type": "Hologram"}"#).unwrap();
        assert_eq!(item.kind, ItemKind::Other);
        assert_eq!(item.name, "");
        assert_eq!(item.user_data, UserData::default());
        assert!(item.image_tags.is_empty());
    }
}
