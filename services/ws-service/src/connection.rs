use crate::hub::{ConnHandle, Hub};
use crate::membership::{MemberCheck, MembershipChecker};
use crate::presence::PresenceReporter;
use crate::ticket;
use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};
use tracing::{debug, info};
use uuid::Uuid;

const CLOSE_UNAUTHORIZED: u16 = 4401;
const OUTBOUND_QUEUE: usize = 256;
const MAX_MESSAGE_SIZE: usize = 1024 * 1024;
const HEARTBEAT: Duration = Duration::from_secs(30);
const PONG_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_LIMIT: u32 = 30;
const SUBSCRIBE_LIMIT: u32 = 10;

#[derive(Clone)]
pub struct WsState {
    pub hub: Arc<Hub>,
    pub jwt_secret: String,
    pub web_origin: String,
    pub membership: MembershipChecker,
    pub presence: PresenceReporter,
    pub manager: redis::aio::ConnectionManager,
    pub shutdown: watch::Receiver<bool>,
    connect_rate: Arc<Mutex<HashMap<String, (u32, Instant)>>>,
}

impl WsState {
    pub fn new(
        hub: Arc<Hub>,
        jwt_secret: String,
        web_origin: String,
        membership: MembershipChecker,
        presence: PresenceReporter,
        manager: redis::aio::ConnectionManager,
        shutdown: watch::Receiver<bool>,
    ) -> Self {
        Self {
            hub,
            jwt_secret,
            web_origin,
            membership,
            presence,
            manager,
            shutdown,
            connect_rate: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn connect_allowed(&self, key: &str) -> bool {
        let mut map = self.connect_rate.lock().expect("rate lock poisoned");
        let now = Instant::now();
        map.retain(|_, (_, start)| now.duration_since(*start) < Duration::from_secs(60));
        let entry = map.entry(key.to_string()).or_insert((0, now));
        if entry.0 >= CONNECT_LIMIT {
            return false;
        }
        entry.0 += 1;
        true
    }
}

#[derive(Deserialize)]
pub struct WsQuery {
    pub ticket: Option<String>,
}

pub fn router(state: WsState) -> Router {
    Router::new()
        .route("/ws", get(ws_handler))
        .with_state(state)
}

fn upgrade_close(upgrade: WebSocketUpgrade, code: u16, reason: &str) -> Response {
    let reason = reason.to_string();
    upgrade
        .on_upgrade(move |mut socket| async move {
            let _ = socket
                .send(Message::Close(Some(CloseFrame {
                    code,
                    reason: reason.into(),
                })))
                .await;
        })
        .into_response()
}

async fn ws_handler(
    State(state): State<WsState>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Origin is checked before any credential work (cheap reject).
    let origin = headers.get("origin").and_then(|v| v.to_str().ok());
    if origin != Some(state.web_origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let rate_key = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("direct")
        .to_string();
    if !state.connect_allowed(&rate_key) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }

    let Some(ticket) = query.ticket else {
        return upgrade_close(ws, CLOSE_UNAUTHORIZED, "missing ticket");
    };
    let claims = match ticket::verify_ticket(&ticket, &state.jwt_secret) {
        Ok(c) => c,
        Err(_) => return upgrade_close(ws, CLOSE_UNAUTHORIZED, "invalid ticket"),
    };
    match ticket::consume_jti(&state.manager, &claims.jti).await {
        Ok(true) => {}
        Ok(false) => return upgrade_close(ws, CLOSE_UNAUTHORIZED, "ticket already used"),
        Err(_) => return upgrade_close(ws, CLOSE_UNAUTHORIZED, "ticket store unavailable"),
    }

    let user_id = claims.sub;
    let ticket_request_id = claims.req_id;
    let state = state;
    ws.max_message_size(MAX_MESSAGE_SIZE)
        .max_frame_size(MAX_MESSAGE_SIZE)
        .on_upgrade(move |socket| handle_socket(socket, state, user_id, ticket_request_id))
        .into_response()
}

fn presence_message(project_id: &str, user_id: &str, online: bool) -> String {
    serde_json::json!({
        "type": "presence", "projectId": project_id, "userId": user_id, "online": online
    })
    .to_string()
}

fn spawn_presence_report(
    state: &WsState,
    user_id: &str,
    online: bool,
    request_id: Option<String>,
) {
    let reporter = state.presence.clone();
    let user_id = user_id.to_string();
    tokio::spawn(async move {
        reporter(user_id, online, request_id).await;
    });
}

async fn handle_socket(
    socket: WebSocket,
    state: WsState,
    user_id: String,
    ticket_request_id: Option<String>,
) {
    let conn_id = Uuid::new_v4();
    // Correlation: connection_id for this socket + the ws-ticket POST's
    // request id (claims.reqId) — both are log fields, never labels.
    info!(
        connection_id = %conn_id,
        user_id = %user_id,
        request_id = %ticket_request_id.as_deref().unwrap_or(""),
        "connection opened"
    );
    if state.hub.register_user(conn_id, &user_id) {
        spawn_presence_report(&state, &user_id, true, ticket_request_id.clone());
    }
    let (out_tx, mut out_rx) = mpsc::channel::<String>(OUTBOUND_QUEUE);
    let (close_tx, mut close_rx) = watch::channel(false);
    let mut close_rx_reader = close_tx.subscribe();
    let mut shutdown_rx_reader = state.shutdown.clone();
    let handle = ConnHandle {
        tx: out_tx.clone(),
        close: close_tx.clone(),
    };
    let _ = &handle;

    let (mut sender, mut receiver) = socket.split();

    // Writer task: queued outbound text + heartbeat Ping frames + close frame.
    let mut shutdown_rx = state.shutdown.clone();
    let writer = tokio::spawn(async move {
        let mut tick = tokio::time::interval(HEARTBEAT);
        tick.tick().await; // consume the immediate first tick
        loop {
            tokio::select! {
                _ = close_rx.changed() => {
                    if *close_rx.borrow() {
                        let _ = sender.send(Message::Close(Some(CloseFrame {
                            code: 1001,
                            reason: "slow consumer or shutdown".into(),
                        }))).await;
                        break;
                    }
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        let _ = sender.send(Message::Close(Some(CloseFrame {
                            code: 1001,
                            reason: "server shutting down".into(),
                        }))).await;
                        break;
                    }
                }
                maybe = out_rx.recv() => {
                    match maybe {
                        Some(text) => {
                            if sender.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = tick.tick() => {
                    if sender.send(Message::Ping(Vec::new().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    let mut last_pong = Instant::now();
    let mut sub_count: u32 = 0;
    let mut sub_window_start = Instant::now();

    'read: loop {
        if *shutdown_rx_reader.borrow() || *close_rx_reader.borrow() {
            break;
        }
        let remaining = PONG_TIMEOUT.saturating_sub(last_pong.elapsed());
        if remaining.is_zero() {
            break;
        }
        let next = tokio::select! {
            _ = shutdown_rx_reader.changed() => break 'read,
            _ = close_rx_reader.changed() => break 'read,
            msg = tokio::time::timeout(remaining, receiver.next()) => msg,
        };
        let msg = match next {
            Ok(Some(Ok(m))) => m,
            Ok(Some(Err(_))) | Ok(None) => break,
            Err(_) => break, // pong timeout: dead connection
        };
        match msg {
            Message::Pong(_) | Message::Ping(_) => {
                last_pong = Instant::now();
            }
            Message::Text(text) => {
                let parsed: Result<serde_json::Value, _> = serde_json::from_str(&text);
                let parsed = match parsed {
                    Ok(v) => v,
                    Err(_) => {
                        send_json(
                            &out_tx,
                            serde_json::json!({
                                "type": "error", "code": "VALIDATION_ERROR", "message": "malformed JSON"
                            }),
                        );
                        continue 'read;
                    }
                };
                // Per-frame correlation id (client-generated) wins over the
                // ticket's; empty string means "none" (never log the frame body).
                let frame_request_id: String = parsed
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                    .or_else(|| ticket_request_id.clone())
                    .unwrap_or_default();
                match parsed.get("type").and_then(|v| v.as_str()) {
                    Some("subscribe") => {
                        let Some(project_id) = parsed.get("projectId").and_then(|v| v.as_str())
                        else {
                            send_json(
                                &out_tx,
                                serde_json::json!({
                                    "type": "error", "code": "VALIDATION_ERROR", "message": "projectId required"
                                }),
                            );
                            continue 'read;
                        };
                        if sub_window_start.elapsed() >= Duration::from_secs(60) {
                            sub_window_start = Instant::now();
                            sub_count = 0;
                        }
                        sub_count += 1;
                        if sub_count > SUBSCRIBE_LIMIT {
                            send_json(
                                &out_tx,
                                serde_json::json!({
                                    "type": "error", "code": "RATE_LIMITED", "message": "too many subscribes"
                                }),
                            );
                            continue 'read;
                        }
                        let check = (state.membership)(
                            project_id.to_string(),
                            user_id.clone(),
                            if frame_request_id.is_empty() {
                                None
                            } else {
                                Some(frame_request_id.clone())
                            },
                        )
                        .await;
                        info!(
                            connection_id = %conn_id,
                            user_id = %user_id,
                            request_id = %frame_request_id,
                            project_id = %project_id,
                            result = ?check,
                            "subscribe membership check"
                        );
                        match check {
                            MemberCheck::Member => {
                                state.hub.subscribe(project_id, conn_id, handle.clone());
                                send_json(
                                    &out_tx,
                                    serde_json::json!({
                                        "type": "subscribed", "projectId": project_id
                                    }),
                                );
                                // Room presence hint (idempotent): everyone in
                                // the room, including the joiner, learns online.
                                state.hub.broadcast(
                                    project_id,
                                    &presence_message(project_id, &user_id, true),
                                );
                            }
                            MemberCheck::NotMember => {
                                send_json(
                                    &out_tx,
                                    serde_json::json!({
                                        "type": "error", "code": "FORBIDDEN", "message": "not a project member"
                                    }),
                                );
                            }
                            MemberCheck::Unavailable => {
                                send_json(
                                    &out_tx,
                                    serde_json::json!({
                                        "type": "error", "code": "INTERNAL", "message": "membership check unavailable"
                                    }),
                                );
                            }
                        }
                    }
                    Some(kind @ ("typing" | "viewing")) => {
                        // Relay only if THIS connection is subscribed to the
                        // room (membership was checked at subscribe time).
                        if let Some(project_id) = parsed.get("projectId").and_then(|v| v.as_str()) {
                            debug!(
                                connection_id = %conn_id,
                                user_id = %user_id,
                                request_id = %frame_request_id,
                                project_id = %project_id,
                                kind = %kind,
                                "relay frame"
                            );
                            if state.hub.is_subscribed(project_id, conn_id) {
                                let issue_id = parsed.get("issueId").and_then(|v| v.as_str());
                                let mut msg = serde_json::json!({
                                    "type": kind, "projectId": project_id, "userId": user_id
                                });
                                if let Some(issue) = issue_id {
                                    msg["issueId"] = serde_json::Value::String(issue.to_string());
                                }
                                state.hub.broadcast(project_id, &msg.to_string());
                            }
                        }
                    }
                    Some("unsubscribe") => {
                        if let Some(project_id) = parsed.get("projectId").and_then(|v| v.as_str()) {
                            state.hub.unsubscribe(project_id, conn_id);
                            if state.hub.room_user_conn_count(project_id, &user_id) == 0 {
                                state.hub.broadcast(
                                    project_id,
                                    &presence_message(project_id, &user_id, false),
                                );
                            }
                        }
                    }
                    _ => {
                        send_json(
                            &out_tx,
                            serde_json::json!({
                                "type": "error", "code": "VALIDATION_ERROR", "message": "unknown message type"
                            }),
                        );
                    }
                }
            }
            Message::Binary(_) => {
                send_json(
                    &out_tx,
                    serde_json::json!({
                        "type": "error", "code": "VALIDATION_ERROR", "message": "text messages only"
                    }),
                );
            }
            Message::Close(_) => break,
        }
    }

    let projects = state.hub.unregister(conn_id);
    for project_id in &projects {
        if state.hub.room_user_conn_count(project_id, &user_id) == 0 {
            state
                .hub
                .broadcast(project_id, &presence_message(project_id, &user_id, false));
        }
    }
    info!(
        connection_id = %conn_id,
        user_id = %user_id,
        request_id = %ticket_request_id.as_deref().unwrap_or(""),
        rooms = projects.len(),
        "connection closed"
    );
    if state.hub.remove_user(conn_id) {
        spawn_presence_report(&state, &user_id, false, ticket_request_id.clone());
    }
    let _ = close_tx.send(true);
    let _ = tokio::time::timeout(Duration::from_secs(1), writer).await;
}

fn send_json(tx: &mpsc::Sender<String>, value: serde_json::Value) {
    // Best effort: a full queue means the writer/hub close path owns recovery.
    let _ = tx.try_send(value.to_string());
}
