use std::collections::HashMap;
use std::sync::LazyLock;

pub use clash_verge_media_unlock::{ServiceBatchEvent, ServiceTargetRequest, UnlockItem};
use parking_lot::Mutex;
use reqwest::{Client, Proxy};
use tauri::{command, ipc::Channel};
use tokio::sync::watch;

static BATCH_CANCELLERS: LazyLock<Mutex<HashMap<String, watch::Sender<bool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct BatchCancelGuard {
    batch_id: String,
}

impl Drop for BatchCancelGuard {
    fn drop(&mut self) {
        BATCH_CANCELLERS.lock().remove(&self.batch_id);
    }
}

#[command]
#[specta::specta]
pub fn get_unlock_items() -> Vec<UnlockItem> {
    clash_verge_media_unlock::default_unlock_items()
}

async fn create_client() -> Result<Client, String> {
    let port = crate::config::MixedPort::effective().await;
    if port == 0 {
        return Err("Local proxy port is unavailable".to_string());
    }
    let proxy = Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|_| "创建代理失败".to_string())?;

    clash_verge_media_unlock::unlock_client_builder()
        .no_proxy()
        .proxy(proxy)
        .build()
        .map_err(|_| "创建HTTP客户端失败".to_string())
}

#[command]
#[specta::specta]
pub async fn check_media_unlock(on_complete: Channel<UnlockItem>) -> Result<Vec<UnlockItem>, String> {
    let client = create_client().await?;
    Ok(clash_verge_media_unlock::check_media_unlock(&client, |item| {
        let _ = on_complete.send(item.clone());
    })
    .await)
}

#[command]
#[specta::specta]
pub async fn check_service_batch(
    batch_id: String,
    targets: Vec<ServiceTargetRequest>,
    on_complete: Channel<ServiceBatchEvent>,
) -> Result<Vec<UnlockItem>, String> {
    let trimmed_id = batch_id.trim();
    if trimmed_id.is_empty() {
        return Err("Batch ID cannot be empty".to_string());
    }
    if targets.is_empty() {
        return Ok(Vec::new());
    }

    let client = create_client().await?;
    let (tx, rx) = watch::channel(false);
    {
        let mut guard = BATCH_CANCELLERS.lock();
        if let Some(previous) = guard.insert(trimmed_id.to_string(), tx) {
            let _ = previous.send(true);
        }
    }
    let _cleanup = BatchCancelGuard {
        batch_id: trimmed_id.to_string(),
    };

    let emitted_batch_id = trimmed_id.to_string();
    let results = clash_verge_media_unlock::check_service_batch(&client, targets, rx, |item| {
        let _ = on_complete.send(ServiceBatchEvent {
            batch_id: emitted_batch_id.clone(),
            item: item.clone(),
        });
    })
    .await;

    Ok(results)
}

#[command]
#[specta::specta]
pub fn cancel_service_batch(batch_id: String) -> bool {
    let trimmed_id = batch_id.trim();
    if trimmed_id.is_empty() {
        return false;
    }
    let tx = BATCH_CANCELLERS.lock().remove(trimmed_id);
    if let Some(sender) = tx {
        let _ = sender.send(true);
        true
    } else {
        false
    }
}

#[command]
#[specta::specta]
pub async fn check_media_unlock_item(name: String) -> Result<UnlockItem, String> {
    let client = create_client().await?;
    clash_verge_media_unlock::check_media_unlock_item(&client, &name).await
}

#[command]
#[specta::specta]
pub async fn check_custom_unlock_item(name: String, url: String) -> Result<UnlockItem, String> {
    let client = create_client().await?;
    clash_verge_media_unlock::check_custom_unlock_item(&client, &name, &url).await
}
