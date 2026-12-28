use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{encode, EncodingKey, Header};
use redis::AsyncCommands;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::{
    connect_async, tungstenite::protocol::Message, MaybeTlsStream, WebSocketStream,
};
use uuid::Uuid;
use ws_service::{app, connection, hub::Hub, membership::MemberCheck, redis_sub};

const SECRET: &str = "test-jwt-secret-at-least-32-chars!!";
const ORIGIN: &str = "http://localhost:3000";

#[derive(Serialize)]
struct Claims {
    sub: String,
    iss: String,
    aud: String,
    typ: String,
    jti: String,
    exp: u64,
}

fn ticket(sub: &str, exp_offset: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    encode(
        &Header::default(),
        &Claims {
            sub: sub.to_string(),
            iss: "core-api".into(),
            aud: "ws-service".into(),
            typ: "ws-ticket".into(),
            jti: Uuid::new_v4().to_string(),
            exp: (now + exp_offset) as u64,
        },
        &EncodingKey::from_secret(SECRET.as_bytes()),
    )
    .unwrap()
}

type MembershipMap = HashMap<(String, String), MemberCheck>;

fn fake_membership(map: MembershipMap) -> ws_service::membership::MembershipChecker {
    Arc::new(
        move |project_id: String, user_id: String, _request_id: Option<String>| {
            let result = map
                .get(&(project_id, user_id))
                .copied()
                .unwrap_or(MemberCheck::NotMember);
            Box::pin(async move { result })
        },
    )
}

struct TestServer {
    addr: std::net::SocketAddr,
    hub: Arc<Hub>,
    shutdown_tx: watch::Sender<bool>,
    server_handle: tokio::task::AbortHandle,
    sub_handle: tokio::task::AbortHandle,
}

async fn spawn(map: MembershipMap) -> TestServer {
    let redis_url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://localhost:6379".into());
    let client = redis::Client::open(redis_url.clone()).expect("redis client");
    let manager = redis::aio::ConnectionManager::new(client.clone())
        .await
        .expect("redis manager (is docker compose up?)");
    let hub = Arc::new(Hub::new());
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let sub_handle = tokio::spawn(redis_sub::run(
        client.clone(),
        hub.clone(),
        shutdown_rx.clone(),
    ));
    let probe: app::Probe = Arc::new(|| Box::pin(async move { true }));
    let state = connection::WsState::new(
        hub.clone(),
        SECRET.into(),
        ORIGIN.into(),
        fake_membership(map),
        ws_service::presence::noop_reporter(),
        manager,
        shutdown_rx,
    );
    let router = app::router(probe, vec!["redis".to_string()]).merge(connection::router(state));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    })
    .abort_handle();
    TestServer {
        addr,
        hub,
        shutdown_tx,
        server_handle,
        sub_handle: sub_handle.abort_handle(),
    }
}

impl TestServer {
    async fn stop(self) {
        let _ = self.shutdown_tx.send(true);
        self.server_handle.abort();
        self.sub_handle.abort();
    }
}

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(addr: std::net::SocketAddr, ticket: &str) -> Ws {
    let url = format!("ws://{addr}/ws?ticket={ticket}");
    let req =
        tokio_tungstenite::tungstenite::client::ClientRequestBuilder::new(url.parse().unwrap())
            .with_header("Origin", ORIGIN);
    let (stream, _) = connect_async(req).await.expect("ws connect");
    stream
}

async fn next_frame_text(stream: &mut Ws, timeout_ms: u64, skip_presence: bool) -> Option<String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }
        match tokio::time::timeout(remaining, stream.next()).await {
            Ok(Some(Ok(Message::Text(t)))) => {
                let text = t.to_string();
                if skip_presence && text.contains("\"presence\"") {
                    continue;
                }
                return Some(text);
            }
            Ok(Some(Ok(Message::Close(_)))) => return None,
            Ok(Some(Ok(_))) => continue,
            _ => return None,
        }
    }
}

async fn next_text(stream: &mut Ws, timeout_ms: u64) -> Option<String> {
    next_frame_text(stream, timeout_ms, true).await
}

async fn next_raw_text(stream: &mut Ws, timeout_ms: u64) -> Option<String> {
    next_frame_text(stream, timeout_ms, false).await
}

/// Next presence frame for `user` (parallel tests share one Redis channel,
/// so unrelated domain events can interleave and must be skipped).
async fn next_presence(stream: &mut Ws, user: &str) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        assert!(
            !remaining.is_zero(),
            "timed out waiting for presence of {user}"
        );
        let frame = next_raw_text(stream, remaining.as_millis() as u64)
            .await
            .expect("presence frame");
        if frame.contains("\"presence\"") && frame.contains(user) {
            return frame;
        }
    }
}

async fn close_code(stream: &mut Ws) -> Option<u16> {
    let next = tokio::time::timeout(Duration::from_secs(5), stream.next()).await;
    match next {
        Ok(Some(Ok(Message::Close(frame)))) => frame.map(|f| f.code.into()),
        _ => None,
    }
}

async fn subscribe(stream: &mut Ws, project: &str) -> String {
    stream
        .send(Message::Text(
            serde_json::json!({"type":"subscribe","projectId":project})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    next_text(stream, 5_000).await.expect("subscribe response")
}

async fn publish(project: &str, marker: &str) {
    let url = std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://localhost:6379".into());
    let mut conn = redis::Client::open(url)
        .unwrap()
        .get_multiplexed_async_connection()
        .await
        .unwrap();
    let event = serde_json::json!({
        "id": Uuid::new_v4().to_string(), "version": 1, "type": "issue.created",
        "projectId": project, "actorId": null,
        "occurredAt": "2026-12-12T00:00:00Z",
        "payload": {"issueId": marker}
    });
    let _: i64 = conn
        .publish("devpulse.events", event.to_string())
        .await
        .unwrap();
}

fn members(pairs: &[(&str, &str)]) -> MembershipMap {
    pairs
        .iter()
        .map(|(p, u)| ((p.to_string(), u.to_string()), MemberCheck::Member))
        .collect()
}

#[tokio::test]
async fn two_clients_same_room_receive_other_room_does_not() {
    let server = spawn(members(&[
        ("p1", "user1"),
        ("p1", "user2"),
        ("p2", "user3"),
    ]))
    .await;
    let mut c1 = connect(server.addr, &ticket("user1", 60)).await;
    let mut c2 = connect(server.addr, &ticket("user2", 60)).await;
    let mut c3 = connect(server.addr, &ticket("user3", 60)).await;
    assert!(subscribe(&mut c1, "p1").await.contains("subscribed"));
    assert!(subscribe(&mut c2, "p1").await.contains("subscribed"));
    assert!(subscribe(&mut c3, "p2").await.contains("subscribed"));

    publish("p1", "marker-room1").await;
    let m1 = next_text(&mut c1, 5_000).await.expect("c1 gets event");
    let m2 = next_text(&mut c2, 5_000).await.expect("c2 gets event");
    assert!(
        m1.contains("marker-room1") && m1.contains("\"event\""),
        "c1: {m1}"
    );
    assert!(m2.contains("marker-room1"), "c2: {m2}");
    assert!(
        next_text(&mut c3, 700).await.is_none(),
        "other room must not receive"
    );

    server.stop().await;
}

#[tokio::test]
async fn non_member_forbidden_and_gets_no_events() {
    let server = spawn(members(&[("p1", "user1")])).await;
    let mut c = connect(server.addr, &ticket("outsider", 60)).await;
    let resp = subscribe(&mut c, "p1").await;
    assert!(resp.contains("FORBIDDEN"), "resp: {resp}");
    publish("p1", "marker-secret").await;
    assert!(next_text(&mut c, 700).await.is_none());
    assert_eq!(server.hub.room_size("p1"), 0);
    server.stop().await;
}

#[tokio::test]
async fn core_down_fails_closed() {
    let mut map = members(&[("p1", "user1")]);
    map.insert(("p1".into(), "user-down".into()), MemberCheck::Unavailable);
    let server = spawn(map).await;
    let mut c = connect(server.addr, &ticket("user-down", 60)).await;
    let resp = subscribe(&mut c, "p1").await;
    assert!(resp.contains("INTERNAL"), "resp: {resp}");
    assert_eq!(server.hub.room_size("p1"), 0);
    server.stop().await;
}

#[tokio::test]
async fn invalid_expired_and_replayed_tickets_close_4401() {
    let server = spawn(members(&[("p1", "user1")])).await;

    let mut bad = connect(server.addr, "not-a-jwt").await;
    assert_eq!(close_code(&mut bad).await, Some(4401));

    let mut expired = connect(server.addr, &ticket("user1", -60)).await;
    assert_eq!(close_code(&mut expired).await, Some(4401));

    let t = ticket("user1", 60);
    let mut first = connect(server.addr, &t).await;
    assert!(subscribe(&mut first, "p1").await.contains("subscribed"));
    first.close(None).await.ok();
    drop(first);

    let mut replay = connect(server.addr, &t).await;
    assert_eq!(
        close_code(&mut replay).await,
        Some(4401),
        "single-use ticket must not replay"
    );

    server.stop().await;
}

fn ticket_with(sub: &str, aud: &str, typ: &str, exp_offset: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    encode(
        &Header::default(),
        &Claims {
            sub: sub.to_string(),
            iss: "core-api".into(),
            aud: aud.into(),
            typ: typ.into(),
            jti: Uuid::new_v4().to_string(),
            exp: (now + exp_offset) as u64,
        },
        &EncodingKey::from_secret(SECRET.as_bytes()),
    )
    .unwrap()
}

#[tokio::test]
async fn wrong_audience_token_closes_4401() {
    let server = spawn(members(&[("p1", "user1")])).await;
    // A core-api access token (aud=core-api, typ=access) is not a ws-ticket.
    let mut c = connect(
        server.addr,
        &ticket_with("user1", "core-api", "access", 900),
    )
    .await;
    assert_eq!(close_code(&mut c).await, Some(4401));
    server.stop().await;
}

#[tokio::test]
async fn wrong_origin_is_rejected_at_handshake() {
    let server = spawn(members(&[("p1", "user1")])).await;
    let url = format!("ws://{}/ws?ticket={}", server.addr, ticket("user1", 60));
    let req =
        tokio_tungstenite::tungstenite::client::ClientRequestBuilder::new(url.parse().unwrap())
            .with_header("Origin", "http://evil.example.com");
    let result = connect_async(req).await;
    assert!(result.is_err(), "non-allowlisted Origin must not upgrade");
    server.stop().await;
}

#[tokio::test]
async fn malformed_and_unknown_messages_get_validation_errors() {
    let server = spawn(members(&[("p1", "user1")])).await;
    let mut c = connect(server.addr, &ticket("user1", 60)).await;
    c.send(Message::Text("not json".into())).await.unwrap();
    let resp = next_text(&mut c, 5_000).await.expect("error response");
    assert!(resp.contains("VALIDATION_ERROR"), "resp: {resp}");

    c.send(Message::Text(r#"{"type":"bogus"}"#.into()))
        .await
        .unwrap();
    let resp = next_text(&mut c, 5_000).await.expect("error response");
    assert!(resp.contains("VALIDATION_ERROR"), "resp: {resp}");
    server.stop().await;
}

#[tokio::test]
async fn unsubscribe_stops_room_events() {
    let server = spawn(members(&[("p1", "user1")])).await;
    let mut c = connect(server.addr, &ticket("user1", 60)).await;
    assert!(subscribe(&mut c, "p1").await.contains("subscribed"));
    c.send(Message::Text(
        serde_json::json!({"type":"unsubscribe","projectId":"p1"})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    publish("p1", "marker-after-unsub").await;
    assert!(next_text(&mut c, 700).await.is_none());
    assert_eq!(server.hub.room_size("p1"), 0);
    server.stop().await;
}

#[tokio::test]
async fn disconnect_cleans_up_room() {
    let server = spawn(members(&[("p1", "user1")])).await;
    let mut c = connect(server.addr, &ticket("user1", 60)).await;
    assert!(subscribe(&mut c, "p1").await.contains("subscribed"));
    assert_eq!(server.hub.room_size("p1"), 1);
    c.close(None).await.ok();
    drop(c);

    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        if server.hub.room_size("p1") == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(server.hub.room_size("p1"), 0);
    assert_eq!(server.hub.room_count(), 0, "empty rooms pruned");
    server.stop().await;
}

#[tokio::test]
async fn typing_relayed_only_to_subscribed_room() {
    let server = spawn(members(&[
        ("p1", "user1"),
        ("p1", "user2"),
        ("p2", "user3"),
    ]))
    .await;
    let mut c1 = connect(server.addr, &ticket("user1", 60)).await;
    let mut c2 = connect(server.addr, &ticket("user2", 60)).await;
    let mut c3 = connect(server.addr, &ticket("user3", 60)).await;
    assert!(subscribe(&mut c1, "p1").await.contains("subscribed"));
    assert!(subscribe(&mut c2, "p1").await.contains("subscribed"));
    assert!(subscribe(&mut c3, "p2").await.contains("subscribed"));

    // c3 (only in p2) tries to type into p1: not subscribed there, dropped.
    c3.send(Message::Text(
        serde_json::json!({"type":"typing","projectId":"p1","issueId":"i1"})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    // No typing frame may reach c2 (unrelated domain events from parallel
    // tests share the Redis channel and are ignored here).
    let deadline = std::time::Instant::now() + Duration::from_millis(700);
    while std::time::Instant::now() < deadline {
        match next_raw_text(&mut c2, 700).await {
            Some(frame) => assert!(
                !frame.contains("\"typing\""),
                "unexpected typing frame: {frame}"
            ),
            None => break,
        }
    }

    // c1 is subscribed to p1: relayed to c2 with sender id + issue id.
    c1.send(Message::Text(
        serde_json::json!({"type":"typing","projectId":"p1","issueId":"i1"})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let got = next_text(&mut c2, 5_000).await.expect("typing frame");
    assert!(
        got.contains("\"typing\"") && got.contains("user1"),
        "got: {got}"
    );
    assert!(got.contains("i1"), "got: {got}");

    server.stop().await;
}

#[tokio::test]
async fn presence_broadcast_on_subscribe_and_disconnect() {
    let server = spawn(members(&[("p1", "user1"), ("p1", "user2")])).await;
    let mut c1 = connect(server.addr, &ticket("user1", 60)).await;
    assert!(subscribe(&mut c1, "p1").await.contains("subscribed"));
    let own = next_presence(&mut c1, "user1").await;
    assert!(
        own.contains("\"presence\"") && own.contains("user1"),
        "own: {own}"
    );
    assert!(own.contains("\"online\":true"), "own: {own}");

    let mut c2 = connect(server.addr, &ticket("user2", 60)).await;
    assert!(subscribe(&mut c2, "p1").await.contains("subscribed"));
    let joined = next_presence(&mut c1, "user2").await;
    assert!(
        joined.contains("\"presence\"") && joined.contains("user2"),
        "joined: {joined}"
    );
    assert!(joined.contains("\"online\":true"), "joined: {joined}");

    c2.close(None).await.ok();
    drop(c2);
    let left = next_presence(&mut c1, "user2").await;
    assert!(
        left.contains("\"presence\"") && left.contains("user2"),
        "left: {left}"
    );
    assert!(left.contains("\"online\":false"), "left: {left}");

    server.stop().await;
}
