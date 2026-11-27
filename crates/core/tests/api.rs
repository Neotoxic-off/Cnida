//! The client against a fake Jellyfin server: every request shape and every error path.
#![allow(clippy::unwrap_used)] // test helpers may panic: a failed setup is a failed test

use cnida_core::models::{
    ItemKind, ItemsPage, LibraryQuery, LibrarySort, MediaItem, PlaybackPlan, UserData,
};
use cnida_core::{ApiError, Device, PlaybackEvent, SavedSession, Server, Session};
use serde_json::{json, Value};
use wiremock::matchers::{body_json, body_partial_json, method, path, query_param};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

const USER_ID: &str = "u1";
const TOKEN: &str = "tok123";
const AUTH: &str = concat!(
    "MediaBrowser Client=\"Cnida\", Device=\"TestPC\", DeviceId=\"gellyfin-testpc\", Version=\"",
    env!("CARGO_PKG_VERSION"),
    "\", Token=\"tok123\""
);

fn device() -> Device {
    Device::from_host_name("TestPC")
}

async fn fake_server(version: &str) -> MockServer {
    let server: MockServer = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/System/Info/Public"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "ServerName": "Den", "Version": version, "Id": "s1" })),
        )
        .mount(&server)
        .await;
    server
}

async fn signed_in(server: &MockServer) -> Session {
    signed_in_as(server, device()).await
}

async fn signed_in_as(server: &MockServer, device: Device) -> Session {
    Mock::given(method("POST"))
        .and(path("/Users/AuthenticateByName"))
        .and(body_json(json!({ "Username": "neo", "Pw": "secret" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "User": { "Id": USER_ID, "Name": "Neo" },
            "AccessToken": TOKEN,
        })))
        .mount(server)
        .await;
    let connected: Server = Server::connect(&server.uri(), device).await.unwrap();
    connected.login("neo", "secret").await.unwrap()
}

/// Mounts an authenticated endpoint; requests without the right token or user do not match.
async fn mount(server: &MockServer, verb: &str, route: &str, answer: Value) {
    Mock::given(method(verb))
        .and(path(route))
        .and(authorized)
        .and(query_param("userId", USER_ID))
        .respond_with(ResponseTemplate::new(200).set_body_json(answer))
        .mount(server)
        .await;
}

fn items(names: &[&str]) -> Value {
    let list: Vec<Value> = names
        .iter()
        .map(|name| json!({ "Id": name, "Name": name, "Type": "Movie" }))
        .collect();
    json!({ "Items": list, "TotalRecordCount": names.len() })
}

#[tokio::test]
async fn connect_reads_server_name() {
    let server: MockServer = fake_server("10.10.3").await;
    let connected: Server = Server::connect(&server.uri(), device()).await.unwrap();
    assert_eq!(connected.name(), "Den");
}

#[tokio::test]
async fn connect_rejects_old_servers_and_bad_addresses() {
    let server: MockServer = fake_server("10.8.13").await;
    assert_eq!(
        Server::connect(&server.uri(), device()).await.unwrap_err(),
        ApiError::UnsupportedServer("10.8.13".to_owned())
    );
    assert!(matches!(
        Server::connect("ftp://nope", device()).await,
        Err(ApiError::InvalidUrl(_))
    ));
}

#[tokio::test]
async fn connect_reports_unreachable_and_non_jellyfin_servers() {
    // Port 9 (discard) is closed on a normal machine.
    assert!(matches!(
        Server::connect("http://127.0.0.1:9", device()).await,
        Err(ApiError::Network(_))
    ));
    let not_jellyfin: MockServer = MockServer::start().await;
    assert_eq!(
        Server::connect(&not_jellyfin.uri(), device())
            .await
            .unwrap_err(),
        ApiError::Http(404)
    );
    Mock::given(path("/System/Info/Public"))
        .respond_with(ResponseTemplate::new(200).set_body_string("<html>hi</html>"))
        .mount(&not_jellyfin)
        .await;
    assert!(matches!(
        Server::connect(&not_jellyfin.uri(), device()).await,
        Err(ApiError::Decode(_))
    ));
}

#[tokio::test]
async fn login_exposes_session_without_token() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    assert_eq!(session.info().user_name, "Neo");
    assert_eq!(session.info().server_name, "Den");
    assert_eq!(session.info().server_url, server.uri());
    let for_ui: String = serde_json::to_string(session.info()).unwrap();
    assert!(!for_ui.contains(TOKEN));
    assert_eq!(
        session.player_header(),
        "Authorization: MediaBrowser Token=\"tok123\""
    );
}

#[tokio::test]
async fn login_with_wrong_password_is_unauthorized() {
    let server: MockServer = fake_server("10.10.3").await;
    Mock::given(path("/Users/AuthenticateByName"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let connected: Server = Server::connect(&server.uri(), device()).await.unwrap();
    assert!(matches!(
        connected.login("neo", "wrong").await,
        Err(ApiError::Unauthorized)
    ));
}

#[tokio::test]
async fn lists_use_the_right_routes() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount(&server, "GET", "/UserViews", items(&["Movies", "Shows"])).await;
    mount(&server, "GET", "/UserItems/Resume", items(&["Resume"])).await;
    mount(&server, "GET", "/Shows/NextUp", items(&["Next"])).await;
    mount(&server, "GET", "/Shows/s1/Seasons", items(&["Season1"])).await;
    mount(
        &server,
        "GET",
        "/Items/Latest",
        json!([{ "Id": "l1", "Name": "Latest", "Type": "Episode" }]),
    )
    .await;

    assert_eq!(session.views().await.unwrap().len(), 2);
    assert_eq!(session.resume_items().await.unwrap()[0].name, "Resume");
    assert_eq!(session.next_up(None).await.unwrap()[0].name, "Next");
    assert_eq!(session.seasons("s1").await.unwrap()[0].name, "Season1");
    let latest: Vec<MediaItem> = session.latest().await.unwrap();
    assert_eq!(latest[0].kind, ItemKind::Episode);
}

#[tokio::test]
async fn library_items_are_paged_and_filtered() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(method("GET"))
        .and(path("/Items"))
        .and(authorized)
        .and(query_param("userId", USER_ID))
        .and(query_param("parentId", "lib1"))
        .and(query_param("recursive", "true"))
        .and(query_param(
            "includeItemTypes",
            "Movie,Series,Video,BoxSet,Playlist,MusicAlbum",
        ))
        .and(query_param("sortBy", "DateCreated,SortName"))
        .and(query_param("sortOrder", "Descending"))
        .and(query_param("filters", "IsUnplayed"))
        .and(query_param("genres", "Drama"))
        .and(query_param("years", "1999"))
        .and(query_param("minCommunityRating", "7"))
        .and(query_param("startIndex", "60"))
        .and(query_param("limit", "30"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["A", "B"])))
        .mount(&server)
        .await;
    let query: LibraryQuery = LibraryQuery {
        sort: LibrarySort::Added,
        unwatched: true,
        genre: Some("Drama".to_owned()),
        year: Some(1999),
        min_rating: Some(7.0),
    };
    let page: ItemsPage = session.library_items("lib1", &query, 60, 30).await.unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.total_record_count, 2);
}

#[tokio::test]
async fn quick_connect_waits_for_approval_then_signs_in() {
    let server: MockServer = fake_server("10.10.3").await;
    Mock::given(method("POST"))
        .and(path("/QuickConnect/Initiate"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({ "Secret": "s3", "Code": "123456" })),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/QuickConnect/Connect"))
        .and(query_param("secret", "s3"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Authenticated": false })))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    let connected: Server = Server::connect(&server.uri(), device()).await.unwrap();
    let pending = connected.quick_connect_start().await.unwrap();
    assert_eq!(pending.code, "123456");
    assert!(connected
        .quick_connect_finish(&pending)
        .await
        .unwrap()
        .is_none());

    Mock::given(method("GET"))
        .and(path("/QuickConnect/Connect"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Authenticated": true })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/Users/AuthenticateWithQuickConnect"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({ "User": { "Id": USER_ID, "Name": "neo" }, "AccessToken": "tok" }),
        ))
        .mount(&server)
        .await;
    let session: Session = connected
        .quick_connect_finish(&pending)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(session.info().user_name, "neo");
}

#[tokio::test]
async fn similar_items_are_listed() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(method("GET"))
        .and(path("/Items/abc/Similar"))
        .and(authorized)
        .and(query_param("limit", "12"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["A", "B"])))
        .mount(&server)
        .await;
    assert_eq!(session.similar("abc").await.unwrap().len(), 2);
}

#[tokio::test]
async fn episodes_search_and_favorites_send_their_filters() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(path("/Shows/s1/Episodes"))
        .and(query_param("seasonId", "se1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["E1"])))
        .mount(&server)
        .await;
    Mock::given(path("/Items"))
        .and(query_param("searchTerm", "blade & runner"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["Found"])))
        .mount(&server)
        .await;
    Mock::given(path("/Items"))
        .and(query_param("filters", "IsFavorite"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["Fav"])))
        .mount(&server)
        .await;

    assert_eq!(session.episodes("s1", "se1").await.unwrap()[0].name, "E1");
    assert_eq!(
        session.search("blade & runner").await.unwrap()[0].name,
        "Found"
    );
    assert_eq!(session.favorites().await.unwrap()[0].name, "Fav");
}

#[tokio::test]
async fn next_up_of_one_show_sends_its_series_id() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(method("GET"))
        .and(path("/Shows/NextUp"))
        .and(authorized)
        .and(query_param("seriesId", "s1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(items(&["E3"])))
        .mount(&server)
        .await;
    assert_eq!(session.next_up(Some("s1")).await.unwrap()[0].name, "E3");
}

#[tokio::test]
async fn watch_stats_ask_for_played_items_and_add_them_up() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(method("GET"))
        .and(path("/Items"))
        .and(authorized)
        .and(query_param("filters", "IsPlayed"))
        .and(query_param("recursive", "true"))
        .and(query_param("includeItemTypes", "Movie,Episode,Video"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Items": [
            { "Id": "m1", "Type": "Movie", "RunTimeTicks": 72_000_000_000_i64, "Genres": ["Horror"] },
            { "Id": "e1", "Type": "Episode", "RunTimeTicks": 36_000_000_000_i64 },
        ]})))
        .mount(&server)
        .await;
    let stats: cnida_core::models::WatchStats = session.watch_stats().await.unwrap();
    assert_eq!((stats.movie_count, stats.episode_count), (1, 1));
    assert_eq!(stats.total_ticks, 108_000_000_000);
    assert_eq!(stats.genres[0].name, "Horror");
}

#[tokio::test]
async fn favorite_and_played_toggle_with_post_and_delete() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount(
        &server,
        "POST",
        "/UserFavoriteItems/i1",
        json!({ "IsFavorite": true }),
    )
    .await;
    mount(
        &server,
        "DELETE",
        "/UserFavoriteItems/i1",
        json!({ "IsFavorite": false }),
    )
    .await;
    mount(
        &server,
        "POST",
        "/UserPlayedItems/i1",
        json!({ "Played": true }),
    )
    .await;
    mount(
        &server,
        "DELETE",
        "/UserPlayedItems/i1",
        json!({ "Played": false }),
    )
    .await;

    assert!(session.set_favorite("i1", true).await.unwrap().is_favorite);
    assert!(!session.set_favorite("i1", false).await.unwrap().is_favorite);
    let played: UserData = session.set_played("i1", true).await.unwrap();
    assert!(played.played);
    assert!(!session.set_played("i1", false).await.unwrap().played);
}

#[tokio::test]
async fn hostile_ids_never_reach_the_network() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    let before: usize = server.received_requests().await.unwrap().len();
    for id in ["../System/Shutdown", "a/b", "a?x=1", ""] {
        assert!(matches!(
            session.item(id).await,
            Err(ApiError::InvalidId(_))
        ));
        assert!(matches!(
            session.set_played(id, true).await,
            Err(ApiError::InvalidId(_))
        ));
        assert!(matches!(
            session.playback_plan(id, true, None).await,
            Err(ApiError::InvalidId(_))
        ));
        assert!(matches!(
            session.episodes("s1", id).await,
            Err(ApiError::InvalidId(_))
        ));
        assert!(matches!(
            session.next_up(Some(id)).await,
            Err(ApiError::InvalidId(_))
        ));
    }
    assert_eq!(server.received_requests().await.unwrap().len(), before);
}

#[tokio::test]
async fn hostile_server_item_id_never_reaches_a_request_path() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount(
        &server,
        "GET",
        "/Items/ep1",
        json!({ "Id": "../System/Shutdown", "Name": "Pilot", "Type": "Episode" }),
    )
    .await;
    let before: usize = server.received_requests().await.unwrap().len();
    assert!(matches!(
        session.playback_plan("ep1", true, None).await,
        Err(ApiError::InvalidId(_))
    ));
    // Only the item itself was fetched.
    assert_eq!(server.received_requests().await.unwrap().len(), before + 1);
}

async fn mount_episode(server: &MockServer, media_sources: Value) {
    mount(
        server,
        "GET",
        "/Items/ep1",
        json!({
            "Id": "ep1", "Name": "Pilot", "Type": "Episode", "SeriesName": "Lost", "SeriesId": "s1",
            "ParentIndexNumber": 1, "IndexNumber": 2,
            "UserData": { "PlaybackPositionTicks": 900000000 }
        }),
    )
    .await;
    mount(
        server,
        "POST",
        "/Items/ep1/PlaybackInfo",
        json!({ "MediaSources": media_sources, "PlaySessionId": "ps1" }),
    )
    .await;
}

#[tokio::test]
async fn playback_plan_streams_the_original_file_and_resumes() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount_episode(
        &server,
        json!([{
            "Id": "ms1",
            "MediaStreams": [
                { "Type": "Video", "Index": 0, "Codec": "hevc" },
                { "Type": "Subtitle", "Index": 2, "Codec": "subrip", "IsExternal": false },
                { "Type": "Subtitle", "Index": 3, "Codec": "subrip", "IsExternal": true,
                  "Language": "fre", "DisplayTitle": "French - SRT" },
                { "Type": "Subtitle", "Index": 4, "Codec": "ass", "IsExternal": true },
                { "Type": "Subtitle", "Index": 5, "Codec": "../x", "IsExternal": true }
            ]
        }]),
    )
    .await;

    let plan: PlaybackPlan = session.playback_plan("ep1", true, None).await.unwrap();
    let base: String = server.uri();
    assert_eq!(
        plan.stream_url,
        format!("{base}/Videos/ep1/stream?static=true&mediaSourceId=ms1")
    );
    assert!(!plan.stream_url.contains(TOKEN));
    assert_eq!(plan.start_seconds, 90.0);
    assert_eq!(plan.title, "Lost · S1:E2 · Pilot");
    assert_eq!(plan.play_session_id, "ps1");
    assert_eq!(plan.headline, "Lost");
    assert_eq!(plan.detail.as_deref(), Some("S1:E2 · Pilot"));
    assert_eq!(
        plan.poster_url,
        Some(format!(
            "{base}/Items/s1/Images/Primary?fillWidth=512&quality=90"
        ))
    );
    assert_eq!(plan.series_id.as_deref(), Some("s1"));
    assert_eq!(plan.external_subtitles.len(), 2);
    assert_eq!(
        plan.external_subtitles[0].url,
        format!("{base}/Videos/ep1/ms1/Subtitles/3/Stream.srt")
    );
    assert_eq!(plan.external_subtitles[0].title, "French - SRT");
    assert_eq!(plan.external_subtitles[0].language.as_deref(), Some("fre"));
    assert!(plan.external_subtitles[1].url.ends_with("/4/Stream.ass"));

    let from_start: PlaybackPlan = session.playback_plan("ep1", false, None).await.unwrap();
    assert_eq!(from_start.start_seconds, 0.0);
}

/// A web player session whose PlaybackInfo request must carry the browser device profile.
async fn web_player_with_sources(server: &MockServer, media_sources: Value) -> Session {
    let session: Session = signed_in_as(server, device().with_web_player()).await;
    Mock::given(method("POST"))
        .and(path("/Items/ep1/PlaybackInfo"))
        .and(authorized)
        .and(body_partial_json(json!({ "DeviceProfile": {
            "SubtitleProfiles": [{ "Format": "vtt", "Method": "External" }]
        } })))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "MediaSources": media_sources, "PlaySessionId": "ps1" })),
        )
        .mount(server)
        .await;
    mount_episode(server, json!([])).await;
    session
}

#[tokio::test]
async fn web_player_direct_plays_with_the_token_in_the_url() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = web_player_with_sources(
        &server,
        json!([{
            "Id": "ms1", "SupportsDirectPlay": true,
            "MediaStreams": [
                { "Type": "Subtitle", "Index": 3, "Codec": "subrip", "IsExternal": true }
            ]
        }]),
    )
    .await;

    let plan: PlaybackPlan = session.playback_plan("ep1", true, None).await.unwrap();
    let base: String = server.uri();
    assert_eq!(
        plan.stream_url,
        format!("{base}/Videos/ep1/stream?static=true&mediaSourceId=ms1&api_key={TOKEN}")
    );
    assert!(!plan.hls);
    assert!(!plan.transcoding);
    assert_eq!(
        plan.external_subtitles[0].url,
        format!("{base}/Videos/ep1/ms1/Subtitles/3/Stream.vtt?api_key={TOKEN}")
    );
}

#[tokio::test]
async fn web_player_plays_the_server_transcode_otherwise() {
    let server: MockServer = fake_server("10.10.3").await;
    let transcode: &str = "/videos/ep1/master.m3u8?MediaSourceId=ms1&ApiKey=tok123";
    let session: Session = web_player_with_sources(
        &server,
        json!([{
            "Id": "ms1", "SupportsDirectPlay": false,
            "TranscodingUrl": transcode, "TranscodingSubProtocol": "hls"
        }]),
    )
    .await;

    let plan: PlaybackPlan = session.playback_plan("ep1", true, None).await.unwrap();
    assert_eq!(plan.stream_url, format!("{}{transcode}", server.uri()));
    assert!(plan.hls);
    assert!(plan.transcoding);
}

#[tokio::test]
async fn web_player_refuses_sources_it_cannot_play() {
    for source in [
        json!({ "Id": "ms1" }),
        json!({ "Id": "ms1", "TranscodingUrl": "//evil.example/x.m3u8" }),
        json!({ "Id": "ms1", "TranscodingUrl": "https://evil.example/x.m3u8" }),
    ] {
        let server: MockServer = fake_server("10.10.3").await;
        let session: Session = web_player_with_sources(&server, json!([source])).await;
        assert_eq!(
            session.playback_plan("ep1", true, None).await.unwrap_err(),
            ApiError::NotPlayable
        );
    }
}

#[tokio::test]
async fn item_without_media_is_not_playable() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount_episode(&server, json!([])).await;
    assert_eq!(
        session.playback_plan("ep1", true, None).await.unwrap_err(),
        ApiError::NotPlayable
    );
}

#[tokio::test]
async fn playback_reports_carry_position_in_ticks() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    mount_episode(&server, json!([{ "Id": "ms1" }])).await;
    let plan: PlaybackPlan = session.playback_plan("ep1", false, None).await.unwrap();

    for (route, ticks, paused) in [
        ("/Sessions/Playing", 0_i64, false),
        ("/Sessions/Playing/Progress", 125_000_000, true),
        ("/Sessions/Playing/Stopped", 300_000_000, false),
    ] {
        Mock::given(method("POST"))
            .and(path(route))
            .and(authorized)
            .and(body_partial_json(json!({
                "ItemId": "ep1", "MediaSourceId": "ms1", "PlaySessionId": "ps1",
                "PositionTicks": ticks, "IsPaused": paused,
            })))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;
    }
    session
        .report_playback(PlaybackEvent::Started, &plan, 0.0, false)
        .await
        .unwrap();
    session
        .report_playback(PlaybackEvent::Progress, &plan, 12.5, true)
        .await
        .unwrap();
    session
        .report_playback(PlaybackEvent::Stopped, &plan, 30.0, false)
        .await
        .unwrap();
}

#[tokio::test]
async fn revoked_token_and_server_errors_are_distinct() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(path("/UserViews"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    Mock::given(path("/Shows/NextUp"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&server)
        .await;
    Mock::given(path("/UserItems/Resume"))
        .respond_with(ResponseTemplate::new(200).set_body_string("not json"))
        .mount(&server)
        .await;
    assert_eq!(session.views().await.unwrap_err(), ApiError::Unauthorized);
    assert_eq!(
        session.next_up(None).await.unwrap_err(),
        ApiError::Http(500)
    );
    assert!(matches!(
        session.resume_items().await,
        Err(ApiError::Decode(_))
    ));
}

#[tokio::test]
async fn saved_session_comes_back_without_a_password() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    let saved: SavedSession = session.to_saved();
    assert_eq!(saved.token, TOKEN);
    assert_eq!(saved.server_url, server.uri());
    assert!(!serde_json::to_string(&saved).unwrap().contains("secret"));

    mount(&server, "GET", "/Users/Me", json!({ "Id": USER_ID })).await;
    mount(&server, "GET", "/UserViews", items(&["Movies"])).await;
    let restored: Session = Session::restore(saved, device()).await.unwrap();
    assert_eq!(restored.info(), session.info());
    assert_eq!(restored.views().await.unwrap().len(), 1);
}

#[tokio::test]
async fn revoked_or_damaged_saved_sessions_are_refused() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(path("/Users/Me"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let saved: SavedSession = session.to_saved();
    assert!(matches!(
        Session::restore(saved.clone(), device()).await,
        Err(ApiError::Unauthorized)
    ));
    let before: usize = server.received_requests().await.unwrap().len();
    for damaged in [
        SavedSession {
            token: "a\", Token=\"b".to_owned(),
            ..saved.clone()
        },
        SavedSession {
            token: String::new(),
            ..saved.clone()
        },
    ] {
        assert!(matches!(
            Session::restore(damaged, device()).await,
            Err(ApiError::Unauthorized)
        ));
    }
    assert!(matches!(
        Session::restore(
            SavedSession {
                user_id: "../x".to_owned(),
                ..saved.clone()
            },
            device()
        )
        .await,
        Err(ApiError::InvalidId(_))
    ));
    assert!(matches!(
        Session::restore(
            SavedSession {
                server_url: "ftp://x".to_owned(),
                ..saved
            },
            device()
        )
        .await,
        Err(ApiError::InvalidUrl(_))
    ));
    // Damaged data never reaches the network.
    assert_eq!(server.received_requests().await.unwrap().len(), before);
}

#[tokio::test]
async fn logout_revokes_the_token() {
    let server: MockServer = fake_server("10.10.3").await;
    let session: Session = signed_in(&server).await;
    Mock::given(method("POST"))
        .and(path("/Sessions/Logout"))
        .and(authorized)
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&server)
        .await;
    session.logout().await.unwrap();
}

/// Exact match on the whole header; wiremock's own `header` matcher splits on commas.
fn authorized(request: &Request) -> bool {
    request
        .headers
        .get("Authorization")
        .is_some_and(|value| value == AUTH)
}
