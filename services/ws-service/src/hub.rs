use std::collections::HashMap;
use std::sync::RwLock;
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

/**
 * Why this works (learning piece — room hub):
 * Shared state is one map: project_id -> { conn_id -> (outbound sender,
 * close signal) } behind a std RwLock. The lock is only ever held for map
 * surgery (insert/remove/clone senders) — NEVER across an await — so a slow
 * consumer cannot stall subscribers or the Redis fan-out. Broadcast clones
 * the sender set under a read lock, drops the guard, then try_send()s into
 * each bounded (256) per-connection channel; a full channel means that client
 * is stuck, so it is unregistered and its socket is closed (its reconnect-
 * refetch path is the recovery mechanism) instead of blocking everyone.
 * Disconnect removes the connection from EVERY room it joined (tracked per
 * connection), and empty rooms are pruned so the map cannot leak.
 */
#[derive(Clone)]
pub struct ConnHandle {
    pub tx: mpsc::Sender<String>,
    pub close: watch::Sender<bool>,
}

type Rooms = HashMap<String, HashMap<Uuid, ConnHandle>>;

pub struct Hub {
    rooms: RwLock<Rooms>,
    memberships: RwLock<HashMap<Uuid, Vec<String>>>,
    /// conn_id -> user_id, for presence first/last transitions (§4).
    conn_users: RwLock<HashMap<Uuid, String>>,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        Self {
            rooms: RwLock::new(HashMap::new()),
            memberships: RwLock::new(HashMap::new()),
            conn_users: RwLock::new(HashMap::new()),
        }
    }

    /// Register a connection handle (created by the connection task) and
    /// subscribe it to a project. Duplicate subscribe is idempotent.
    pub fn subscribe(&self, project_id: &str, conn_id: Uuid, handle: ConnHandle) {
        {
            let mut rooms = self.rooms.write().expect("hub lock poisoned");
            rooms
                .entry(project_id.to_string())
                .or_default()
                .insert(conn_id, handle);
        }
        let mut memberships = self.memberships.write().expect("hub lock poisoned");
        let entry = memberships.entry(conn_id).or_default();
        if !entry.iter().any(|p| p == project_id) {
            entry.push(project_id.to_string());
        }
    }

    /// Register conn -> user. Returns true when this is the user's FIRST
    /// connection in this process (presence: report online).
    pub fn register_user(&self, conn_id: Uuid, user_id: &str) -> bool {
        let mut conn_users = self.conn_users.write().expect("hub lock poisoned");
        let first = !conn_users.values().any(|u| u == user_id);
        conn_users.insert(conn_id, user_id.to_string());
        first
    }

    /// Drop conn -> user. Returns true when it was the user's LAST
    /// connection in this process (presence: report offline).
    pub fn remove_user(&self, conn_id: Uuid) -> bool {
        let mut conn_users = self.conn_users.write().expect("hub lock poisoned");
        let Some(user_id) = conn_users.remove(&conn_id) else {
            return false;
        };
        !conn_users.values().any(|u| u == &user_id)
    }

    /// Live connections of `user_id` currently subscribed to `project_id`.
    pub fn room_user_conn_count(&self, project_id: &str, user_id: &str) -> usize {
        let rooms = self.rooms.read().expect("hub lock poisoned");
        let Some(room) = rooms.get(project_id) else {
            return 0;
        };
        let conn_users = self.conn_users.read().expect("hub lock poisoned");
        room.keys()
            .filter(|conn_id| conn_users.get(*conn_id).map(|u| u.as_str()) == Some(user_id))
            .count()
    }

    /// Remove a connection from every room it joined; prune empty rooms.
    /// Returns the rooms the connection was in (presence offline fan-out).
    pub fn unregister(&self, conn_id: Uuid) -> Vec<String> {
        let projects: Vec<String> = {
            let mut memberships = self.memberships.write().expect("hub lock poisoned");
            memberships.remove(&conn_id).unwrap_or_default()
        };
        let mut rooms = self.rooms.write().expect("hub lock poisoned");
        for project_id in &projects {
            if let Some(room) = rooms.get_mut(project_id) {
                room.remove(&conn_id);
                if room.is_empty() {
                    rooms.remove(project_id);
                }
            }
        }
        projects
    }

    /// Fan out a text message to one room. Returns the number delivered.
    /// Slow consumers (full channel) are closed and unregistered.
    pub fn broadcast(&self, project_id: &str, message: &str) -> usize {
        let targets: Vec<(Uuid, ConnHandle)> = {
            let rooms = self.rooms.read().expect("hub lock poisoned");
            match rooms.get(project_id) {
                Some(room) => room.iter().map(|(id, h)| (*id, h.clone())).collect(),
                None => return 0,
            }
        };
        let mut delivered = 0;
        let mut slow: Vec<(Uuid, ConnHandle)> = Vec::new();
        for (conn_id, handle) in targets {
            match handle.tx.try_send(message.to_string()) {
                Ok(()) => delivered += 1,
                Err(mpsc::error::TrySendError::Full(_)) => slow.push((conn_id, handle)),
                Err(mpsc::error::TrySendError::Closed(_)) => slow.push((conn_id, handle)),
            }
        }
        for (conn_id, handle) in slow {
            self.unregister(conn_id);
            let _ = handle.close.send(true); // tell its writer task to close the socket
        }
        delivered
    }

    /// Remove a connection from ONE room (explicit unsubscribe).
    pub fn unsubscribe(&self, project_id: &str, conn_id: Uuid) {
        {
            let mut rooms = self.rooms.write().expect("hub lock poisoned");
            if let Some(room) = rooms.get_mut(project_id) {
                room.remove(&conn_id);
                if room.is_empty() {
                    rooms.remove(project_id);
                }
            }
        }
        let mut memberships = self.memberships.write().expect("hub lock poisoned");
        if let Some(entry) = memberships.get_mut(&conn_id) {
            entry.retain(|p| p != project_id);
            if entry.is_empty() {
                memberships.remove(&conn_id);
            }
        }
    }

    pub fn broadcast_resync(&self) -> usize {
        let projects: Vec<String> = {
            let rooms = self.rooms.read().expect("hub lock poisoned");
            rooms.keys().cloned().collect()
        };
        let message = r#"{"type":"resync"}"#;
        projects.iter().map(|p| self.broadcast(p, message)).sum()
    }

    pub fn room_size(&self, project_id: &str) -> usize {
        let rooms = self.rooms.read().expect("hub lock poisoned");
        rooms.get(project_id).map(|r| r.len()).unwrap_or(0)
    }

    /// Whether this connection is currently subscribed to the room
    /// (typing frames are only relayed for subscribed connections).
    pub fn is_subscribed(&self, project_id: &str, conn_id: Uuid) -> bool {
        let memberships = self.memberships.read().expect("hub lock poisoned");
        memberships
            .get(&conn_id)
            .map(|projects| projects.iter().any(|p| p == project_id))
            .unwrap_or(false)
    }

    pub fn room_count(&self) -> usize {
        let rooms = self.rooms.read().expect("hub lock poisoned");
        rooms.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn handle(buffer: usize) -> (ConnHandle, mpsc::Receiver<String>, watch::Receiver<bool>) {
        let (tx, rx) = mpsc::channel(buffer);
        let (close_tx, close_rx) = watch::channel(false);
        (
            ConnHandle {
                tx,
                close: close_tx,
            },
            rx,
            close_rx,
        )
    }

    #[test]
    fn broadcast_reaches_room_members_only_and_duplicate_subscribe_is_idempotent() {
        let hub = Hub::new();
        let c1 = Uuid::new_v4();
        let c2 = Uuid::new_v4();
        let c3 = Uuid::new_v4();
        let (h1, mut r1, _) = handle(8);
        let (h2, mut r2, _) = handle(8);
        let (h3, mut r3, _) = handle(8);
        hub.subscribe("p1", c1, h1.clone());
        hub.subscribe("p1", c1, h1); // duplicate: still one entry
        hub.subscribe("p1", c2, h2);
        hub.subscribe("p2", c3, h3);
        assert_eq!(hub.room_size("p1"), 2);

        assert_eq!(hub.broadcast("p1", "hello"), 2);
        assert_eq!(r1.try_recv().unwrap(), "hello");
        assert_eq!(r2.try_recv().unwrap(), "hello");
        assert!(r3.try_recv().is_err());
    }

    #[test]
    fn slow_consumer_is_unregistered() {
        let hub = Hub::new();
        let c1 = Uuid::new_v4();
        let (h1, _rx1, _) = handle(1); // never drained
        hub.subscribe("p1", c1, h1);
        assert_eq!(hub.broadcast("p1", "one"), 1);
        assert_eq!(
            hub.broadcast("p1", "two"),
            0,
            "full channel = slow consumer dropped"
        );
        assert_eq!(hub.room_size("p1"), 0);
        assert_eq!(hub.room_count(), 0, "empty rooms are pruned");
    }

    #[test]
    fn unregister_removes_from_all_rooms() {
        let hub = Hub::new();
        let c1 = Uuid::new_v4();
        let (h1, _, _) = handle(8);
        hub.subscribe("p1", c1, h1.clone());
        hub.subscribe("p2", c1, h1);
        hub.unregister(c1);
        assert_eq!(hub.room_size("p1"), 0);
        assert_eq!(hub.room_size("p2"), 0);
        assert_eq!(hub.room_count(), 0);
    }

    #[test]
    fn presence_first_and_last_connection_transitions() {
        let hub = Hub::new();
        let c1 = Uuid::new_v4();
        let c2 = Uuid::new_v4();
        assert!(hub.register_user(c1, "u1")); // first for u1
        assert!(!hub.register_user(c2, "u1")); // second tab/socket
        assert!(!hub.remove_user(c1)); // not last
        assert!(hub.remove_user(c2)); // last
        assert!(!hub.remove_user(c2)); // already gone
    }

    #[test]
    fn room_user_conn_count_tracks_subscriptions() {
        let hub = Hub::new();
        let c1 = Uuid::new_v4();
        let c2 = Uuid::new_v4();
        let c3 = Uuid::new_v4();
        let (h1, _, _) = handle(8);
        let (h2, _, _) = handle(8);
        let (h3, _, _) = handle(8);
        hub.register_user(c1, "u1");
        hub.register_user(c2, "u1");
        hub.register_user(c3, "u2");
        hub.subscribe("p1", c1, h1);
        hub.subscribe("p1", c2, h2);
        hub.subscribe("p1", c3, h3);
        assert_eq!(hub.room_user_conn_count("p1", "u1"), 2);
        assert_eq!(hub.room_user_conn_count("p1", "u2"), 1);
        assert_eq!(hub.room_user_conn_count("p2", "u1"), 0);
        hub.unsubscribe("p1", c1);
        assert_eq!(hub.room_user_conn_count("p1", "u1"), 1);
        let rooms = hub.unregister(c2);
        assert_eq!(rooms, vec!["p1".to_string()]);
        assert_eq!(hub.room_user_conn_count("p1", "u1"), 0);
    }

    #[test]
    fn broadcast_resync_reaches_all_rooms() {
        let hub = Hub::new();
        let (h1, mut r1, _) = handle(8);
        let (h2, mut r2, _) = handle(8);
        hub.subscribe("p1", Uuid::new_v4(), h1);
        hub.subscribe("p2", Uuid::new_v4(), h2);
        assert_eq!(hub.broadcast_resync(), 2);
        assert!(r1.try_recv().unwrap().contains("resync"));
        assert!(r2.try_recv().unwrap().contains("resync"));
    }
}
