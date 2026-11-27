//! Jellyfin HTTP client. A [`Server`] is reachable but anonymous; logging in yields a
//! [`Session`], the only type that can call authenticated endpoints.

use std::time::Duration;

use reqwest::header::AUTHORIZATION;
use reqwest::{Method, RequestBuilder, Response, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::models::{
    seconds_to_ticks, ticks_to_seconds, AuthResponse, ExternalSubtitle, ItemKind, ItemsPage,
    LibraryFilters, LibraryQuery, LibrarySort, MediaItem, MediaSource, PlaybackInfo, PlaybackPlan,
    PublicInfo, QuickConnect, QuickConnectState, Segment, SegmentKind, SegmentsPage, SessionInfo,
    UserData, WatchStats,
};

/// Where a player fetches the media from.
struct PlayableStream {
    url: String,
    /// Whether `url` is an HLS playlist.
    hls: bool,
    /// Whether the server converts the file on the fly instead of sending the original.
    transcoding: bool,
}

const CLIENT_NAME: &str = "Cnida";
const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");
/// The per-user routes this client calls (`/UserViews`, `/UserItems/...`) appeared in 10.9.
const MIN_SERVER_VERSION: (u32, u32) = (10, 9);
/// Item types shown in libraries, search and favorites.
const BROWSABLE_TYPES: &str = "Movie,Series,Video,BoxSet,Playlist,MusicAlbum";
const SEARCHABLE_TYPES: &str = "Movie,Series,Episode,Video,BoxSet,MusicAlbum,Audio";
/// What can be queued for playback.
const PLAYABLE_TYPES: &str = "Movie,Episode,Video,Audio";

/// Identifies this installation to the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    id: String,
    name: String,
    web_player: bool,
}

impl Device {
    /// Derives a stable device from the machine name, so no id has to be stored on disk.
    pub fn from_host_name(host_name: &str) -> Device {
        // The name ends up inside a quoted header value: keep only harmless characters.
        let name: String = host_name
            .chars()
            .filter(|character| character.is_ascii_alphanumeric() || "-_".contains(*character))
            .collect();
        let name: String = if name.is_empty() {
            "Windows".to_owned()
        } else {
            name
        };
        Device {
            // The app's former name: servers tie the access token to this id, so it stays.
            id: format!("gellyfin-{}", name.to_ascii_lowercase()),
            name,
            web_player: false,
        }
    }

    /// The same device under another id. The id goes inside a quoted header: pass only ASCII
    /// letters, digits, `-` and `_`.
    pub fn with_id(self, id: String) -> Device {
        Device { id, ..self }
    }

    /// The same device, playing in a web view (`<video>`) instead of an embedded player:
    /// it gets streams a browser can decode, with the token in the URL.
    pub fn with_web_player(self) -> Device {
        Device {
            web_player: true,
            ..self
        }
    }

    fn authorization(&self, token: Option<&str>) -> String {
        let mut header: String = format!(
            "MediaBrowser Client=\"{CLIENT_NAME}\", Device=\"{}\", DeviceId=\"{}\", Version=\"{CLIENT_VERSION}\"",
            self.name, self.id
        );
        if let Some(token) = token {
            header.push_str(&format!(", Token=\"{token}\""));
        }
        header
    }
}

/// Which playback milestone is reported to the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackEvent {
    /// Playback began.
    Started,
    /// Periodic position update.
    Progress,
    /// Playback ended; the server stores the resume position.
    Stopped,
}

/// A reachable Jellyfin server, before login.
#[derive(Debug, Clone)]
pub struct Server {
    http: reqwest::Client,
    base: String,
    device: Device,
    info: PublicInfo,
}

impl Server {
    /// Checks that `address` is a supported Jellyfin server.
    pub async fn connect(address: &str, device: Device) -> Result<Server, ApiError> {
        let base: String = normalize_address(address)?;
        let http: reqwest::Client = http_client()?;
        let info: PublicInfo = read_json(http.get(format!("{base}/System/Info/Public"))).await?;
        if !is_supported_version(&info.version) {
            return Err(ApiError::UnsupportedServer(info.version));
        }
        Ok(Server {
            http,
            base,
            device,
            info,
        })
    }

    /// Display name of the server.
    pub fn name(&self) -> &str {
        &self.info.server_name
    }

    /// Signs in. The password is sent once and never kept.
    pub async fn login(&self, user_name: &str, password: &str) -> Result<Session, ApiError> {
        let request: RequestBuilder = self
            .http
            .post(format!("{}/Users/AuthenticateByName", self.base))
            .header(AUTHORIZATION, self.device.authorization(None))
            .json(&json!({ "Username": user_name, "Pw": password }));
        let auth: AuthResponse = read_json(request).await?;
        self.session(auth)
    }

    /// Starts a Quick Connect sign-in: the user approves the returned code on a device
    /// that is already signed in.
    pub async fn quick_connect_start(&self) -> Result<QuickConnect, ApiError> {
        let request: RequestBuilder = self
            .http
            .post(format!("{}/QuickConnect/Initiate", self.base))
            .header(AUTHORIZATION, self.device.authorization(None));
        read_json(request).await
    }

    /// Finishes a Quick Connect sign-in. `None` while the code is not approved yet.
    pub async fn quick_connect_finish(
        &self,
        pending: &QuickConnect,
    ) -> Result<Option<Session>, ApiError> {
        let check: RequestBuilder = self
            .http
            .get(format!("{}/QuickConnect/Connect", self.base))
            .query(&[("secret", &pending.secret)]);
        let state: QuickConnectState = read_json(check).await?;
        if !state.authenticated {
            return Ok(None);
        }
        let request: RequestBuilder = self
            .http
            .post(format!("{}/Users/AuthenticateWithQuickConnect", self.base))
            .header(AUTHORIZATION, self.device.authorization(None))
            .json(&json!({ "Secret": pending.secret }));
        let auth: AuthResponse = read_json(request).await?;
        self.session(auth).map(Some)
    }

    fn session(&self, auth: AuthResponse) -> Result<Session, ApiError> {
        check_id(&auth.user.id)?;
        Ok(Session {
            http: self.http.clone(),
            base: self.base.clone(),
            authorization: self.device.authorization(Some(&auth.access_token)),
            web_player: self.device.web_player,
            token: auth.access_token,
            user_id: auth.user.id,
            info: SessionInfo {
                server_url: self.base.clone(),
                server_name: self.info.server_name.clone(),
                user_name: auth.user.name,
            },
        })
    }
}

/// What must be kept to sign in again without the password. Deliberately not `Debug`: it
/// holds the access token.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSession {
    /// Base URL of the server.
    pub server_url: String,
    /// Display name of the server.
    pub server_name: String,
    /// Id of the signed-in user.
    pub user_id: String,
    /// Display name of the signed-in user.
    pub user_name: String,
    /// The access token.
    pub token: String,
}

/// A signed-in connection. Deliberately not `Debug`: it holds the access token.
#[derive(Clone)]
pub struct Session {
    http: reqwest::Client,
    base: String,
    authorization: String,
    web_player: bool,
    token: String,
    user_id: String,
    info: SessionInfo,
}

impl Session {
    /// What to keep in order to come back later with [`Session::restore`].
    pub fn to_saved(&self) -> SavedSession {
        SavedSession {
            server_url: self.base.clone(),
            server_name: self.info.server_name.clone(),
            user_id: self.user_id.clone(),
            user_name: self.info.user_name.clone(),
            token: self.token.clone(),
        }
    }

    /// Comes back with a saved session. Fails with [`ApiError::Unauthorized`] when the
    /// server no longer accepts the token.
    pub async fn restore(saved: SavedSession, device: Device) -> Result<Session, ApiError> {
        let base: String = normalize_address(&saved.server_url)?;
        check_id(&saved.user_id)?;
        // The token goes into a quoted header value: anything unusual is not a token.
        let plausible: bool = !saved.token.is_empty()
            && saved.token.len() <= 256
            && saved.token.chars().all(|c: char| c.is_ascii_alphanumeric());
        if !plausible {
            return Err(ApiError::Unauthorized);
        }
        let session: Session = Session {
            http: http_client()?,
            authorization: device.authorization(Some(&saved.token)),
            web_player: device.web_player,
            token: saved.token,
            user_id: saved.user_id,
            info: SessionInfo {
                server_url: base.clone(),
                server_name: saved.server_name,
                user_name: saved.user_name,
            },
            base,
        };
        expect_success(session.request(Method::GET, "/Users/Me")).await?;
        Ok(session)
    }

    /// What the UI may know about this session.
    pub fn info(&self) -> &SessionInfo {
        &self.info
    }

    /// HTTP header line that lets the media player fetch streams. It carries the token in
    /// a header, so the token never appears in a URL.
    pub fn player_header(&self) -> String {
        format!("Authorization: MediaBrowser Token=\"{}\"", self.token)
    }

    /// The libraries of the user.
    pub async fn views(&self) -> Result<Vec<MediaItem>, ApiError> {
        let page: ItemsPage = self.get("/UserViews", &[]).await?;
        Ok(page.items)
    }

    /// One page of what a library holds, ordered and narrowed down by `query`.
    pub async fn library_items(
        &self,
        library_id: &str,
        query: &LibraryQuery,
        start_index: u32,
        limit: u32,
    ) -> Result<ItemsPage, ApiError> {
        let start_index: String = start_index.to_string();
        let limit: String = limit.to_string();
        let year: Option<String> = query.year.map(|year: i32| -> String { year.to_string() });
        let min_rating: Option<String> = query
            .min_rating
            .map(|rating: f32| -> String { rating.to_string() });
        // The name breaks ties, so the order is stable from one page to the next.
        let (sort_by, sort_order): (&str, &str) = match query.sort {
            LibrarySort::Name => ("SortName", "Ascending"),
            LibrarySort::Added => ("DateCreated,SortName", "Descending"),
            LibrarySort::Released => ("PremiereDate,SortName", "Descending"),
            LibrarySort::Rating => ("CommunityRating,SortName", "Descending"),
        };
        let mut params: Vec<(&str, &str)> = vec![
            ("parentId", check_id(library_id)?),
            ("recursive", "true"),
            ("includeItemTypes", BROWSABLE_TYPES),
            ("sortBy", sort_by),
            ("sortOrder", sort_order),
            ("startIndex", &start_index),
            ("limit", &limit),
        ];
        if query.unwatched {
            params.push(("filters", "IsUnplayed"));
        }
        if let Some(genre) = &query.genre {
            params.push(("genres", genre));
        }
        if let Some(year) = &year {
            params.push(("years", year));
        }
        if let Some(min_rating) = &min_rating {
            params.push(("minCommunityRating", min_rating));
        }
        self.get("/Items", &params).await
    }

    /// The genres and years a library can be filtered by.
    pub async fn library_filters(&self, library_id: &str) -> Result<LibraryFilters, ApiError> {
        let query: [(&str, &str); 2] = [
            ("parentId", check_id(library_id)?),
            ("includeItemTypes", BROWSABLE_TYPES),
        ];
        self.get("/Items/Filters", &query).await
    }

    /// What a collection or an album contains, in order.
    pub async fn children(&self, parent_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 3] = [
            ("parentId", check_id(parent_id)?),
            ("sortBy", "ParentIndexNumber,IndexNumber,SortName"),
            ("fields", "Overview"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(page.items)
    }

    /// The entries of a playlist, in order.
    pub async fn playlist_items(&self, playlist_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let path: String = format!("/Playlists/{}/Items", check_id(playlist_id)?);
        let page: ItemsPage = self.get(&path, &[("fields", "Overview")]).await?;
        Ok(page.items)
    }

    /// Up to 50 playable items found under a library, a show or a collection, shuffled.
    pub async fn shuffled(&self, parent_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 5] = [
            ("parentId", check_id(parent_id)?),
            ("recursive", "true"),
            ("includeItemTypes", PLAYABLE_TYPES),
            ("sortBy", "Random"),
            ("limit", "50"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(page.items)
    }

    /// Movies and shows a person worked on, newest first.
    pub async fn person_items(&self, person_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 5] = [
            ("personIds", check_id(person_id)?),
            ("recursive", "true"),
            ("includeItemTypes", "Movie,Series"),
            ("sortBy", "PremiereDate,SortName"),
            ("sortOrder", "Descending"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(page.items)
    }

    /// The trailers stored on the server for an item.
    pub async fn local_trailers(&self, item_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let path: String = format!("/Items/{}/LocalTrailers", check_id(item_id)?);
        self.get(&path, &[]).await
    }

    /// One item with all its details.
    pub async fn item(&self, item_id: &str) -> Result<MediaItem, ApiError> {
        let path: String = format!("/Items/{}", check_id(item_id)?);
        self.get(&path, &[]).await
    }

    /// Movies or shows that resemble an item.
    pub async fn similar(&self, item_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let path: String = format!("/Items/{}/Similar", check_id(item_id)?);
        let page: ItemsPage = self.get(&path, &[("limit", "12")]).await?;
        Ok(page.items)
    }

    /// The seasons of a show.
    pub async fn seasons(&self, series_id: &str) -> Result<Vec<MediaItem>, ApiError> {
        let path: String = format!("/Shows/{}/Seasons", check_id(series_id)?);
        let page: ItemsPage = self.get(&path, &[]).await?;
        Ok(page.items)
    }

    /// The episodes of one season of a show.
    pub async fn episodes(
        &self,
        series_id: &str,
        season_id: &str,
    ) -> Result<Vec<MediaItem>, ApiError> {
        let path: String = format!("/Shows/{}/Episodes", check_id(series_id)?);
        let query: [(&str, &str); 2] = [("seasonId", check_id(season_id)?), ("fields", "Overview")];
        let page: ItemsPage = self.get(&path, &query).await?;
        Ok(page.items)
    }

    /// Items the user started and did not finish.
    pub async fn resume_items(&self) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 3] = [
            ("mediaTypes", "Video"),
            ("limit", "12"),
            ("fields", "Overview"),
        ];
        let page: ItemsPage = self.get("/UserItems/Resume", &query).await?;
        Ok(page.items)
    }

    /// The next unwatched episode of each show in progress, or of one show only.
    pub async fn next_up(&self, series_id: Option<&str>) -> Result<Vec<MediaItem>, ApiError> {
        let mut query: Vec<(&str, &str)> = vec![("limit", "12"), ("fields", "Overview")];
        if let Some(id) = series_id {
            query.push(("seriesId", check_id(id)?));
        }
        let page: ItemsPage = self.get("/Shows/NextUp", &query).await?;
        Ok(page.items)
    }

    /// Recently added items.
    pub async fn latest(&self) -> Result<Vec<MediaItem>, ApiError> {
        self.get("/Items/Latest", &[("limit", "18"), ("fields", "Overview")])
            .await
    }

    /// Movies, shows and episodes whose name matches `term`.
    pub async fn search(&self, term: &str) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 4] = [
            ("searchTerm", term),
            ("recursive", "true"),
            ("includeItemTypes", SEARCHABLE_TYPES),
            ("limit", "48"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(page.items)
    }

    /// Everything the user marked as favorite.
    pub async fn favorites(&self) -> Result<Vec<MediaItem>, ApiError> {
        let query: [(&str, &str); 4] = [
            ("filters", "IsFavorite"),
            ("recursive", "true"),
            ("includeItemTypes", SEARCHABLE_TYPES),
            ("sortBy", "SortName"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(page.items)
    }

    /// Adds up everything the user has watched to the end.
    pub async fn watch_stats(&self) -> Result<WatchStats, ApiError> {
        let query: [(&str, &str); 5] = [
            ("filters", "IsPlayed"),
            ("recursive", "true"),
            ("includeItemTypes", "Movie,Episode,Video"),
            ("fields", "Genres"),
            ("enableImageTypes", "Primary,Backdrop"),
        ];
        let page: ItemsPage = self.get("/Items", &query).await?;
        Ok(WatchStats::from_items(page.items))
    }

    /// Marks or unmarks an item as favorite and returns its new state.
    pub async fn set_favorite(&self, item_id: &str, favorite: bool) -> Result<UserData, ApiError> {
        let path: String = format!("/UserFavoriteItems/{}", check_id(item_id)?);
        read_json(self.request(toggle_method(favorite), &path)).await
    }

    /// Marks an item as watched or unwatched and returns its new state.
    pub async fn set_played(&self, item_id: &str, played: bool) -> Result<UserData, ApiError> {
        let path: String = format!("/UserPlayedItems/{}", check_id(item_id)?);
        read_json(self.request(toggle_method(played), &path)).await
    }

    /// The episodes right before and after `item` in its show. Best effort: playback must
    /// not fail because the neighbours are unknown.
    async fn neighbours(&self, item: &MediaItem) -> (Option<String>, Option<String>) {
        let series_id: Option<&str> = item
            .series_id
            .as_deref()
            .and_then(|id: &str| -> Option<&str> { check_id(id).ok() });
        let (ItemKind::Episode, Some(series_id)) = (item.kind, series_id) else {
            return (None, None);
        };
        let path: String = format!("/Shows/{series_id}/Episodes");
        let query: [(&str, &str); 2] = [("adjacentTo", item.id.as_str()), ("limit", "3")];
        let page: Result<ItemsPage, ApiError> = self.get(&path, &query).await;
        let episodes: Vec<MediaItem> = page.map(|page| page.items).unwrap_or_default();
        let id_at = |index: usize| -> Option<String> {
            episodes.get(index).map(|episode| episode.id.clone())
        };
        match episodes.iter().position(|episode| episode.id == item.id) {
            Some(index) => (index.checked_sub(1).and_then(id_at), id_at(index + 1)),
            None => (None, None),
        }
    }

    /// Intro and credits of an item. Best effort: servers before 10.10 know none.
    async fn segments(&self, item_id: &str) -> Vec<Segment> {
        let path: String = format!("/MediaSegments/{item_id}");
        let query: [(&str, &str); 2] = [
            ("includeSegmentTypes", "Intro"),
            ("includeSegmentTypes", "Outro"),
        ];
        let page: Result<SegmentsPage, ApiError> = self.get(&path, &query).await;
        page.unwrap_or_default()
            .items
            .into_iter()
            .filter(|raw| raw.kind != SegmentKind::Other && raw.end_ticks > raw.start_ticks)
            .map(|raw| Segment {
                kind: raw.kind,
                start: ticks_to_seconds(raw.start_ticks),
                end: ticks_to_seconds(raw.end_ticks),
            })
            .collect()
    }

    /// Prepares direct playback of an item. With `resume`, playback starts where the user
    /// stopped; otherwise at the beginning. `media_source_id` picks one version of an item
    /// that has several; without it the first one plays.
    pub async fn playback_plan(
        &self,
        item_id: &str,
        resume: bool,
        media_source_id: Option<&str>,
    ) -> Result<PlaybackPlan, ApiError> {
        let item: MediaItem = self.item(item_id).await?;
        // The server's id goes into every request path and URL below.
        check_id(&item.id)?;
        let path: String = format!("/Items/{}/PlaybackInfo", item.id);
        let body: Value = if self.web_player {
            json!({ "DeviceProfile": web_device_profile() })
        } else {
            json!({})
        };
        let request: RequestBuilder = self.request(Method::POST, &path).json(&body);
        let info: PlaybackInfo = read_json(request).await?;
        let mut sources = info.media_sources.into_iter();
        let source: MediaSource = match media_source_id {
            Some(wanted) => sources.find(|source| source.id == wanted),
            None => sources.next(),
        }
        .ok_or(ApiError::NotPlayable)?;
        check_id(&source.id)?;
        let audio_only: bool = item.kind == ItemKind::Audio;

        let external_subtitles: Vec<ExternalSubtitle> = source
            .media_streams
            .iter()
            .filter(|stream| stream.kind == "Subtitle" && stream.is_external)
            .filter_map(|stream| {
                let codec: &str = stream.codec.as_deref()?;
                let safe: bool = codec.chars().all(|c| c.is_ascii_alphanumeric());
                // Jellyfin names the SubRip codec "subrip" but serves it as "srt". A web view
                // only reads WebVTT, which the server converts to.
                let format: &str = match codec {
                    _ if self.web_player => "vtt",
                    "subrip" => "srt",
                    _ => codec,
                };
                let url: String = format!(
                    "{}/Videos/{}/{}/Subtitles/{}/Stream.{format}",
                    self.base, item.id, source.id, stream.index
                );
                safe.then(|| ExternalSubtitle {
                    url: self.web_player_url(url),
                    title: stream
                        .display_title
                        .clone()
                        .unwrap_or_else(|| "External".to_owned()),
                    language: stream.language.clone(),
                })
            })
            .collect();

        let start_seconds: f64 = if resume {
            ticks_to_seconds(item.user_data.playback_position_ticks)
        } else {
            0.0
        };
        let title: String = match (
            &item.series_name,
            item.parent_index_number,
            item.index_number,
        ) {
            (Some(series), Some(season), Some(episode)) => {
                format!("{series} · S{season}:E{episode} · {}", item.name)
            }
            _ => match &item.album_artist {
                Some(artist) if audio_only => format!("{artist} · {}", item.name),
                _ => item.name.clone(),
            },
        };
        let episode_code: Option<String> = match (item.parent_index_number, item.index_number) {
            (Some(season), Some(episode)) => Some(format!("S{season}:E{episode} · {}", item.name)),
            _ => None,
        };
        let (headline, detail): (String, Option<String>) = match (&item.series_name, episode_code) {
            (Some(series), code) => (series.clone(), code.or_else(|| Some(item.name.clone()))),
            (None, _) => (
                item.name.clone(),
                item.production_year
                    .map(|year: i32| -> String { year.to_string() }),
            ),
        };
        // An episode is best recognized by the poster of its show.
        let poster_owner: Option<&str> = match &item.series_id {
            Some(series_id) => check_id(series_id).ok(),
            None => item
                .image_tags
                .contains_key("Primary")
                .then_some(item.id.as_str()),
        };
        let poster_url: Option<String> = poster_owner.map(|owner: &str| -> String {
            format!(
                "{}/Items/{owner}/Images/Primary?fillWidth=512&quality=90",
                self.base
            )
        });
        let (previous_id, next_id): (Option<String>, Option<String>) = self.neighbours(&item).await;
        let segments: Vec<Segment> = if audio_only {
            Vec::new()
        } else {
            self.segments(&item.id).await
        };
        let route: &str = if audio_only { "Audio" } else { "Videos" };
        let static_url: String = format!(
            "{}/{route}/{}/stream?static=true&mediaSourceId={}",
            self.base, item.id, source.id
        );
        let stream: PlayableStream = self.playable_stream(static_url, &source)?;
        Ok(PlaybackPlan {
            headline,
            detail,
            poster_url,
            previous_id,
            next_id,
            segments,
            audio_only,
            series_id: item.series_id.clone(),
            stream_url: stream.url,
            hls: stream.hls,
            transcoding: stream.transcoding,
            item_id: item.id,
            media_source_id: source.id,
            play_session_id: info.play_session_id.unwrap_or_default(),
            external_subtitles,
            start_seconds,
            title,
        })
    }

    /// Tells the server where playback is, so it can show and store progress.
    pub async fn report_playback(
        &self,
        event: PlaybackEvent,
        plan: &PlaybackPlan,
        position_seconds: f64,
        paused: bool,
    ) -> Result<(), ApiError> {
        let path: &str = match event {
            PlaybackEvent::Started => "/Sessions/Playing",
            PlaybackEvent::Progress => "/Sessions/Playing/Progress",
            PlaybackEvent::Stopped => "/Sessions/Playing/Stopped",
        };
        let body: Value = json!({
            "ItemId": plan.item_id,
            "MediaSourceId": plan.media_source_id,
            "PlaySessionId": plan.play_session_id,
            "PositionTicks": seconds_to_ticks(position_seconds),
            "IsPaused": paused,
            "CanSeek": true,
            "PlayMethod": if plan.transcoding { "Transcode" } else { "DirectPlay" },
        });
        expect_success(self.request(Method::POST, path).json(&body)).await
    }

    /// Revokes the access token on the server.
    pub async fn logout(&self) -> Result<(), ApiError> {
        expect_success(self.request(Method::POST, "/Sessions/Logout")).await
    }

    /// The stream to play. The embedded player plays the original file; a web view plays it
    /// only when the server says it can, otherwise the server's transcode.
    fn playable_stream(
        &self,
        static_url: String,
        source: &MediaSource,
    ) -> Result<PlayableStream, ApiError> {
        let original = |url: String| -> PlayableStream {
            PlayableStream {
                url,
                hls: false,
                transcoding: false,
            }
        };
        if !self.web_player {
            return Ok(original(static_url));
        }
        if source.supports_direct_play {
            return Ok(original(self.web_player_url(static_url)));
        }
        // Only a path on this server: a full URL from the server is never followed.
        let transcoding_path: &str = source
            .transcoding_url
            .as_deref()
            .filter(|path: &&str| path.starts_with('/') && !path.starts_with("//"))
            .ok_or(ApiError::NotPlayable)?;
        Ok(PlayableStream {
            url: format!("{}{transcoding_path}", self.base),
            hls: source.transcoding_sub_protocol.as_deref() == Some("hls"),
            transcoding: true,
        })
    }

    /// A web view cannot send the token in a header, so it goes in the URL.
    fn web_player_url(&self, url: String) -> String {
        if !self.web_player {
            return url;
        }
        let separator: char = if url.contains('?') { '&' } else { '?' };
        format!("{url}{separator}api_key={}", self.token)
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{}{path}", self.base))
            .header(AUTHORIZATION, &self.authorization)
            .query(&[("userId", &self.user_id)])
    }

    async fn get<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, ApiError> {
        read_json(self.request(Method::GET, path).query(query)).await
    }
}

/// What a web view can play, in the shape of jellyfin-web's `browserDeviceProfile.js`.
fn web_device_profile() -> Value {
    json!({
        "DirectPlayProfiles": [
            { "Type": "Video", "Container": "mp4,m4v", "VideoCodec": "h264,hevc,av1",
              "AudioCodec": "aac,mp3,opus,flac" },
            { "Type": "Video", "Container": "webm", "VideoCodec": "vp9,av1",
              "AudioCodec": "opus,vorbis" },
            { "Type": "Audio", "Container": "mp3,flac,opus,ogg,webm" },
            { "Type": "Audio", "Container": "m4a,mp4", "AudioCodec": "aac,alac" }
        ],
        "TranscodingProfiles": [
            { "Type": "Video", "Context": "Streaming", "Protocol": "hls", "Container": "ts",
              "VideoCodec": "h264", "AudioCodec": "aac", "MaxAudioChannels": "2",
              "MinSegments": "1" },
            { "Type": "Audio", "Context": "Streaming", "Protocol": "http", "Container": "mp3",
              "AudioCodec": "mp3", "MaxAudioChannels": "2" }
        ],
        "SubtitleProfiles": [{ "Format": "vtt", "Method": "External" }]
    })
}

fn http_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(network)
}

fn toggle_method(on: bool) -> Method {
    if on {
        Method::POST
    } else {
        Method::DELETE
    }
}

fn network(error: reqwest::Error) -> ApiError {
    // `without_url`: an error message must never echo a URL back to the UI.
    ApiError::Network(error.without_url().to_string())
}

async fn send(request: RequestBuilder) -> Result<Response, ApiError> {
    let response: Response = request.send().await.map_err(network)?;
    let status: StatusCode = response.status();
    if status == StatusCode::UNAUTHORIZED {
        Err(ApiError::Unauthorized)
    } else if !status.is_success() {
        Err(ApiError::Http(status.as_u16()))
    } else {
        Ok(response)
    }
}

async fn read_json<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, ApiError> {
    send(request)
        .await?
        .json()
        .await
        .map_err(|error| ApiError::Decode(error.without_url().to_string()))
}

async fn expect_success(request: RequestBuilder) -> Result<(), ApiError> {
    send(request).await.map(|_| ())
}

/// Ids are interpolated into URL paths: only GUID characters may pass.
fn check_id(id: &str) -> Result<&str, ApiError> {
    let valid: bool = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if valid {
        Ok(id)
    } else {
        Err(ApiError::InvalidId(id.to_owned()))
    }
}

/// Turns what the user typed into a base URL without trailing slash.
fn normalize_address(address: &str) -> Result<String, ApiError> {
    let trimmed: &str = address.trim();
    if trimmed.is_empty() {
        return Err(invalid_address(address));
    }
    // People type "192.168.1.10:8096"; Jellyfin's default is plain http.
    let with_scheme: String = if trimmed.contains("://") {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    };
    let url: Url = Url::parse(&with_scheme).map_err(|_| invalid_address(address))?;
    let acceptable: bool = matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    if !acceptable {
        return Err(invalid_address(address));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn invalid_address(address: &str) -> ApiError {
    ApiError::InvalidUrl(address.to_owned())
}

fn is_supported_version(version: &str) -> bool {
    let parts: Vec<Option<u32>> = version
        .split('.')
        .map(|part: &str| -> Option<u32> { part.parse().ok() })
        .collect();
    match (
        parts.first().copied().flatten(),
        parts.get(1).copied().flatten(),
    ) {
        (Some(major), Some(minor)) => (major, minor) >= MIN_SERVER_VERSION,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_addresses() {
        assert_eq!(
            normalize_address(" 192.168.1.10:8096/ "),
            Ok("http://192.168.1.10:8096".to_owned())
        );
        assert_eq!(
            normalize_address("https://tv.example.com/jellyfin/"),
            Ok("https://tv.example.com/jellyfin".to_owned())
        );
    }

    #[test]
    fn rejects_unusable_addresses() {
        for address in [
            "",
            "   ",
            "ftp://host",
            "file:///c:/x",
            "http://user:pw@host",
            "http://host/?a=b",
            "http://",
        ] {
            assert!(
                matches!(normalize_address(address), Err(ApiError::InvalidUrl(_))),
                "{address}"
            );
        }
    }

    #[test]
    fn checks_ids() {
        assert!(check_id("0a1B2c3d-4e5f").is_ok());
        for id in ["", "../System", "a/b", "a?b=c", "a b", &"a".repeat(65)] {
            assert_eq!(
                check_id(id),
                Err(ApiError::InvalidId(id.to_owned())),
                "{id}"
            );
        }
    }

    #[test]
    fn checks_server_versions() {
        assert!(is_supported_version("10.9.0"));
        assert!(is_supported_version("10.11.2"));
        assert!(is_supported_version("11.0"));
        assert!(!is_supported_version("10.8.13"));
        assert!(!is_supported_version("banana"));
        assert!(!is_supported_version(""));
    }

    #[test]
    fn device_is_stable_and_header_safe() {
        let device: Device = Device::from_host_name("Neo's \"PC\", 2");
        assert_eq!(device, Device::from_host_name("Neo's \"PC\", 2"));
        assert_eq!(device.name, "NeosPC2");
        assert_eq!(device.id, "gellyfin-neospc2");
        assert_eq!(Device::from_host_name("").name, "Windows");
        let header: String = device.authorization(Some("tok"));
        assert!(header.starts_with("MediaBrowser Client=\"Cnida\""));
        assert!(header.ends_with("Token=\"tok\""));
        assert!(!device.authorization(None).contains("Token"));
    }
}
