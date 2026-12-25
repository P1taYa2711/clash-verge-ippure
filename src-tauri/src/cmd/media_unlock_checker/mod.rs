pub use clash_verge_media_unlock::UnlockItem;
use reqwest::{Client, Proxy};
use tauri::{command, ipc::Channel};

#[command]
#[specta::specta]
pub fn get_unlock_items() -> Vec<UnlockItem> {
    clash_verge_media_unlock::default_unlock_items()
}

async fn create_client() -> Result<Client, String> {
    let port = crate::config::MixedPort::effective().await;
    let proxy = Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|_| "创建代理失败".to_string())?;

    clash_verge_media_unlock::unlock_client_builder()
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
