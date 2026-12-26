use serde_json::{Value, json};

pub(crate) const KIND: &str = "turn/promptSuggestion/updated";

pub(crate) fn fields(params: &Value) -> Option<(&str, &str)> {
    let turn_id = params["turnId"].as_str()?;
    let text = params["text"].as_str()?.trim();
    if turn_id.trim().is_empty() || turn_id.len() > 256 || text.is_empty() || text.len() > 1024 {
        return None;
    }
    Some((turn_id, text))
}

pub(crate) fn event(thread_id: &str, turn_id: &Value, text: &Value) -> Option<Value> {
    if thread_id.is_empty() {
        return None;
    }
    let params = json!({"turnId": turn_id, "text": text});
    let (turn_id, text) = fields(&params)?;
    Some(json!({
        "method": KIND,
        "params": {"threadId": thread_id, "turnId": turn_id, "text": text}
    }))
}

pub(crate) fn from_codex(params: &Value) -> Option<Value> {
    if params["result"]["type"] != "completed" {
        return None;
    }
    event(
        params["threadId"].as_str()?,
        &params["sourceTurnId"],
        &params["result"]["text"],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_prediction_preserves_text_and_source_turn() {
        let mut params = json!({
            "threadId": "thread",
            "sourceTurnId": "turn",
            "result": {"type": "completed", "text": "运行回归测试"}
        });
        assert_eq!(
            from_codex(&params).unwrap(),
            json!({"method": KIND, "params": {"threadId": "thread", "turnId": "turn", "text": "运行回归测试"}})
        );
        params["result"]["text"] = json!("测".repeat(342));
        assert!(from_codex(&params).is_none());
        params["result"]["text"] = Value::Null;
        assert!(from_codex(&params).is_none());
        params["result"] = json!({"type": "failed", "text": "not a prediction"});
        assert!(from_codex(&params).is_none());
    }
}
