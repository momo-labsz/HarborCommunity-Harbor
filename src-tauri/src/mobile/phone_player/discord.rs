use discord_social_rpc::{
    Activity, ActivityStatus, ActivityType, Assets, Button, DiscordRpcClient, DiscordSocialRpc,
    Error, Timestamps,
};
use jni::{
    objects::{JObject, JString},
    sys::jint,
    JNIEnv,
};
use serde_json::Value;
use std::cell::RefCell;

// PhoneDiscord serializes all JNI calls on one worker. Never run the crate's
// blocking Tokio runtime on the UI thread or inside Tauri's runtime.
thread_local! {
    static CLIENT: RefCell<Option<DiscordRpcClient>> = const { RefCell::new(None) };
}

fn activity(data: &Value) -> Activity {
    let field = |key: &str| data[key].as_str().unwrap_or_default();
    let millis = |key: &str| {
        data[key]
            .as_i64()
            .unwrap_or_default()
            .max(0)
            .saturating_mul(1000)
    };
    let kind = if field("activityType") == "listening" {
        ActivityType::Listening
    } else {
        ActivityType::Watching
    };
    let name = match field("name").trim() {
        "" => "Harbor",
        title => title,
    };
    let mut result = Activity::new().set_name(name).set_activity_type(kind);
    if !field("details").is_empty() {
        result = result.set_details(field("details"));
    }
    if !field("state").is_empty() {
        result = result.set_state(field("state"));
    }
    let (start, end) = (millis("startTs"), millis("endTs"));
    if start > 0 || end > 0 {
        let mut timestamps = Timestamps::new();
        if start > 0 {
            timestamps = timestamps.set_start(start);
        }
        if end > 0 {
            timestamps = timestamps.set_end(end);
        }
        result = result.set_timestamps(timestamps);
    }
    if field("posterUrl").starts_with("https://") {
        result = result.set_assets(
            Assets::new()
                .set_large_image(field("posterUrl"))
                .set_large_text(field("largeText")),
        );
    }
    for (index, button) in data["buttons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|link| {
            let url = link["url"].as_str()?;
            let label = link["label"].as_str()?;
            (url.starts_with("https://") && !label.trim().is_empty())
                .then(|| Button::new(label, url))
        })
        .take(2)
        .enumerate()
    {
        result = if index == 0 {
            result.set_top_button(button)
        } else {
            result.set_bottom_button(button)
        };
    }
    result
}

#[no_mangle]
pub extern "system" fn Java_app_harbor_PhoneDiscord_gateway(
    mut env: JNIEnv,
    _: JObject,
    operation: jint,
    input: JString,
) -> jint {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let Ok(raw) = env.get_string(&input) else {
            return 0;
        };
        let text: String = raw.into();
        CLIENT.with_borrow_mut(|slot| {
            if operation == 0 || operation == 1 {
                if let Some(old) = slot.take() {
                    let _ = old.stop_activity();
                }
                if operation == 0 {
                    return 1;
                }
                let Ok(client) = DiscordSocialRpc::new("1560796168663859263")
                    .and_then(|rpc| rpc.create_new_client(&text))
                else {
                    return 0;
                };
                if let Err(error) = client.start_activity() {
                    let _ = client.stop_activity();
                    return match error {
                        Error::InvalidToken(_) => -1,
                        Error::Network(_) => -2,
                        _ => 0,
                    };
                }
                *slot = Some(client);
            }
            let Some(client) = slot else { return 0 };
            if operation == 2 {
                let next = if text.is_empty() {
                    Activity::new()
                } else if let Ok(value) = serde_json::from_str(&text) {
                    activity(&value)
                } else {
                    return 0;
                };
                if client.set_activity(&next).is_err() {
                    return 0;
                }
            }
            match client.activity_status() {
                ActivityStatus::Ok => 1,
                ActivityStatus::Disconnected => 2,
                _ => 0,
            }
        })
    }))
    .unwrap_or(0)
}
