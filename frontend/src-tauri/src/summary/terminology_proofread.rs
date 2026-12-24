use crate::database::repositories::setting::SettingsRepository;
use crate::state::AppState;
use crate::summary::llm_client::{generate_summary, LLMProvider};
use chrono::Utc;
use log::{info, warn};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqlitePool};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio_util::sync::CancellationToken;

const MAX_SEGMENTS_PER_BATCH: usize = 30;
const MAX_CHARS_PER_BATCH: usize = 2800;

static ACTIVE_PROOFREAD_TOKEN: LazyLock<Mutex<Option<CancellationToken>>> =
    LazyLock::new(|| Mutex::new(None));

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TranscriptRow {
    pub id: String,
    pub transcript: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofreadProgressEvent {
    pub meeting_id: String,
    pub current_batch: usize,
    pub total_batches: usize,
    pub progress_percentage: u8,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofreadResult {
    pub meeting_id: String,
    pub total_segments: usize,
    pub updated_segments: usize,
    pub skipped_batches: usize,
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Serialize)]
struct BatchSegmentInput<'a> {
    i: usize,
    t: &'a str,
}

#[derive(Debug, Deserialize)]
struct BatchSegmentOutput {
    #[serde(alias = "index")]
    i: usize,
    #[serde(alias = "text", alias = "transcript")]
    t: String,
}

struct ActiveTokenGuard;

impl Drop for ActiveTokenGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = ACTIVE_PROOFREAD_TOKEN.lock() {
            *guard = None;
        }
    }
}

pub(crate) fn build_batches<'a>(
    rows: &'a [TranscriptRow],
    max_segments: usize,
    max_chars: usize,
) -> Vec<&'a [TranscriptRow]> {
    if rows.is_empty() {
        return Vec::new();
    }

    let max_segments = max_segments.max(1);
    let max_chars = max_chars.max(1);
    let mut batches = Vec::new();
    let mut start = 0;
    let mut current_chars = 0;

    for (idx, row) in rows.iter().enumerate() {
        let seg_chars = row.transcript.chars().count();
        let count_in_batch = idx - start;
        if count_in_batch > 0
            && (count_in_batch >= max_segments || current_chars + seg_chars > max_chars)
        {
            batches.push(&rows[start..idx]);
            start = idx;
            current_chars = 0;
        }
        current_chars += seg_chars;
    }

    if start < rows.len() {
        batches.push(&rows[start..]);
    }

    batches
}

fn strip_think_blocks(raw: &str) -> String {
    let mut text = raw.to_string();
    loop {
        let lower = text.to_ascii_lowercase();
        let Some(start) = lower.find("<think>") else {
            break;
        };
        if let Some(end_rel) = lower[start..].find("</think>") {
            let end = start + end_rel + "</think>".len();
            text.replace_range(start..end, "");
        } else {
            text.truncate(start);
            break;
        }
    }
    text.trim().to_string()
}

fn extract_json_payload(cleaned: &str) -> Option<&str> {
    let trimmed = cleaned.trim();

    // Strip fenced markdown block if present
    let unfenced = if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest.find('\n').map(|pos| &rest[pos + 1..]).unwrap_or(rest);
        after_lang
            .rfind("```")
            .map(|end| after_lang[..end].trim())
            .unwrap_or(after_lang.trim())
    } else {
        trimmed
    };

    if (unfenced.starts_with('[') && unfenced.ends_with(']'))
        || (unfenced.starts_with('{') && unfenced.ends_with('}'))
    {
        return Some(unfenced);
    }

    // Fallback: locate outermost JSON array
    if let (Some(start), Some(end)) = (unfenced.find('['), unfenced.rfind(']')) {
        if start <= end {
            return Some(&unfenced[start..=end]);
        }
    }

    // Fallback: locate outermost JSON object
    if let (Some(start), Some(end)) = (unfenced.find('{'), unfenced.rfind('}')) {
        if start <= end {
            return Some(&unfenced[start..=end]);
        }
    }

    None
}

pub(crate) fn parse_proofread_updates(
    raw: &str,
    batch_len: usize,
) -> Result<Vec<(usize, String)>, String> {
    let stripped = strip_think_blocks(raw);
    let payload = extract_json_payload(&stripped)
        .ok_or_else(|| "模型返回内容中未找到合法的 JSON 结构".to_string())?;

    let value: serde_json::Value =
        serde_json::from_str(payload).map_err(|e| format!("解析 JSON 失败：{}", e))?;

    let items_value = match value {
        serde_json::Value::Array(arr) => arr,
        serde_json::Value::Object(mut map) => {
            if let Some(serde_json::Value::Array(arr)) = map
                .remove("updates")
                .or_else(|| map.remove("items"))
                .or_else(|| map.remove("segments"))
                .or_else(|| map.remove("corrections"))
            {
                arr
            } else {
                return Err("JSON 对象中未包含 updates/items/segments 数组".to_string());
            }
        }
        _ => return Err("模型返回的 JSON 顶层结构不是数组或对象".to_string()),
    };

    let mut deduped: HashMap<usize, String> = HashMap::new();
    for item in items_value {
        let Ok(parsed) = serde_json::from_value::<BatchSegmentOutput>(item) else {
            continue;
        };
        if parsed.i >= batch_len {
            continue;
        }
        let corrected = parsed.t.trim().to_string();
        if corrected.is_empty() {
            continue;
        }
        deduped.insert(parsed.i, corrected);
    }

    let mut updates: Vec<(usize, String)> = deduped.into_iter().collect();
    updates.sort_by_key(|(idx, _)| *idx);
    Ok(updates)
}

fn build_prompts(
    industry_names: &[String],
    vocabulary: &[String],
    meeting_context: Option<&str>,
    batch: &[TranscriptRow],
) -> (String, String) {
    let system_prompt = r#"你是一名专业的中文及中英混合会议语音转录术语校对助手。
你的唯一任务是根据用户提供的行业背景与行业术语词表，纠正语音识别（ASR）文本中的专业术语错误、英文缩写误拼、中英混说误识别和同音/近音错别字。

必须严格遵守以下规则：
1. 只修正明显的专业术语、缩写、产品/系统代号、专有名词及词表映射（如 "误写 => 正确术语"）对应的错误。
2. 严禁改写原意、总结、润色口语、合并或拆分段落、增删无关内容。
3. 严禁修改没有术语错误的片段。
4. 必须严格输出合法 JSON 数组，不要包含任何解释说明或 Markdown 文本。
5. 输出格式为：[{"i": 0, "t": "修正后的完整该段文本"}]，其中 i 为输入数组中的整数索引。如果本批次没有任何片段需要修改，直接输出 []。"#
        .to_string();

    let industries_line = if industry_names.is_empty() {
        "未指定（按词表通用校对）".to_string()
    } else {
        industry_names.join("、")
    };

    let vocab_block = vocabulary
        .iter()
        .map(|term| format!("- {}", term))
        .collect::<Vec<_>>()
        .join("\n");

    let segments_input: Vec<BatchSegmentInput<'_>> = batch
        .iter()
        .enumerate()
        .map(|(i, row)| BatchSegmentInput {
            i,
            t: row.transcript.as_str(),
        })
        .collect();

    let segments_json =
        serde_json::to_string(&segments_input).unwrap_or_else(|_| "[]".to_string());

    let context_block = meeting_context
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|ctx| format!("【会议主题与背景】\n{}\n\n", ctx))
        .unwrap_or_default();

    let user_prompt = format!(
        "{}【所属行业】\n{}\n\n【行业术语与纠错词表】\n{}\n\n【待校对转录片段（JSON 数组）】\n{}\n\n请仅输出需要修改片段的 JSON 数组：",
        context_block, industries_line, vocab_block, segments_json
    );

    (system_prompt, user_prompt)
}

pub(crate) async fn apply_transcript_updates(
    pool: &SqlitePool,
    meeting_id: &str,
    updates: &[(String, String)],
) -> Result<usize, sqlx::Error> {
    if updates.is_empty() {
        return Ok(0);
    }

    let mut conn = pool.acquire().await?;
    let mut tx = conn.begin().await?;
    let mut affected = 0usize;

    for (transcript_id, new_text) in updates {
        let res = sqlx::query(
            "UPDATE transcripts SET transcript = ? WHERE id = ? AND meeting_id = ?",
        )
        .bind(new_text)
        .bind(transcript_id)
        .bind(meeting_id)
        .execute(&mut *tx)
        .await?;
        affected += res.rows_affected() as usize;
    }

    if affected > 0 {
        let now = Utc::now();
        sqlx::query("UPDATE meetings SET updated_at = ? WHERE id = ?")
            .bind(now)
            .bind(meeting_id)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;
    Ok(affected)
}

fn emit_progress(
    app: &AppHandle,
    meeting_id: &str,
    current_batch: usize,
    total_batches: usize,
    progress_percentage: u8,
    message: impl Into<String>,
) {
    let payload = ProofreadProgressEvent {
        meeting_id: meeting_id.to_string(),
        current_batch,
        total_batches,
        progress_percentage,
        message: message.into(),
    };
    let _ = app.emit("transcript-proofread-progress", payload);
}

#[tauri::command]
pub async fn cancel_transcript_proofread_command() -> Result<(), String> {
    if let Ok(guard) = ACTIVE_PROOFREAD_TOKEN.lock() {
        if let Some(token) = guard.as_ref() {
            token.cancel();
            info!("Cancelled active transcript terminology proofreading");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn proofread_meeting_transcripts(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    industry_names: Vec<String>,
    vocabulary: Vec<String>,
    meeting_context: Option<String>,
) -> Result<ProofreadResult, String> {
    let meeting_id = meeting_id.trim().to_string();
    if meeting_id.is_empty() {
        return Err("会议 ID 不能为空".to_string());
    }

    let clean_vocab: Vec<String> = vocabulary
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let clean_meeting_context = meeting_context
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if clean_vocab.is_empty() && clean_meeting_context.is_none() {
        return Err("请至少选择一个行业预设、输入自定义专业术语或提供会议背景信息".to_string());
    }

    let clean_industries: Vec<String> = industry_names
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // Register cancellation token and prevent overlapping runs
    let cancel_token = {
        let mut guard = ACTIVE_PROOFREAD_TOKEN
            .lock()
            .map_err(|_| "术语校对状态锁异常".to_string())?;
        if guard.is_some() {
            return Err("已有术语校对任务正在运行，请等待完成或先取消".to_string());
        }
        let token = CancellationToken::new();
        *guard = Some(token.clone());
        token
    };
    let _guard = ActiveTokenGuard;

    let pool = state.db_manager.pool();

    // Load transcripts in chronological order
    let rows: Vec<TranscriptRow> = sqlx::query_as::<_, (String, String)>(
        "SELECT id, transcript FROM transcripts WHERE meeting_id = ? ORDER BY COALESCE(audio_start_time, 0.0) ASC, rowid ASC",
    )
    .bind(&meeting_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("读取会议转录内容失败：{}", e))?
    .into_iter()
    .map(|(id, transcript)| TranscriptRow { id, transcript })
    .collect();

    if rows.is_empty() {
        return Err("当前会议暂无可校对的转录文本".to_string());
    }

    // Load saved summary LLM configuration
    let model_config = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("读取 AI 模型配置失败：{}", e))?
        .ok_or_else(|| "尚未配置 AI 摘要模型，请先在「设置 → 模型设置」中配置大语言模型".to_string())?;

    let provider_str = model_config.provider.trim().to_string();
    let model_name = model_config.model.trim().to_string();
    if provider_str.is_empty() || model_name.is_empty() {
        return Err("尚未配置 AI 摘要模型，请先在「设置 → 模型设置」中完成配置".to_string());
    }

    let provider = LLMProvider::from_str(&provider_str)
        .map_err(|_| format!("不支持的 AI 模型服务商：{}", provider_str))?;

    let api_key = if provider == LLMProvider::Ollama
        || provider == LLMProvider::BuiltInAI
        || provider.is_custom()
    {
        String::new()
    } else {
        match SettingsRepository::get_api_key(pool, &provider_str).await {
            Ok(Some(key)) if !key.trim().is_empty() => key,
            Ok(_) => {
                return Err(format!(
                    "尚未配置 {} 的 API 密钥，请先在「设置 → 模型设置」中填写",
                    provider_str
                ))
            }
            Err(e) => return Err(format!("读取 {} API 密钥失败：{}", provider_str, e)),
        }
    };

    let ollama_endpoint = if provider == LLMProvider::Ollama {
        model_config.ollama_endpoint.clone()
    } else {
        None
    };

    let (
        effective_provider,
        custom_openai_endpoint,
        custom_openai_api_key,
        custom_openai_max_tokens,
        custom_openai_temperature,
        custom_openai_top_p,
    ) = if provider.is_custom() {
        match SettingsRepository::get_custom_openai_config(pool).await {
            Ok(Some(cfg)) => {
                let resolved_provider = if cfg.protocol.eq_ignore_ascii_case("anthropic")
                    || provider == LLMProvider::CustomAnthropic
                {
                    LLMProvider::CustomAnthropic
                } else {
                    LLMProvider::CustomOpenAI
                };
                (
                    resolved_provider,
                    Some(cfg.endpoint),
                    cfg.api_key,
                    cfg.max_tokens.map(|t| t as u32),
                    cfg.temperature,
                    cfg.top_p,
                )
            }
            Ok(None) => {
                return Err("尚未保存自定义模型服务配置，请先在「设置 → 摘要」中完成配置".to_string());
            }
            Err(e) => return Err(format!("读取自定义模型配置失败：{}", e)),
        }
    } else {
        (provider.clone(), None, None, None, None, None)
    };
    let provider = effective_provider;

    let final_api_key = if provider.is_custom() {
        custom_openai_api_key.unwrap_or_default()
    } else {
        api_key
    };

    let app_data_dir = app.path().app_data_dir().ok();
    let client = Client::new();
    let batches = build_batches(&rows, MAX_SEGMENTS_PER_BATCH, MAX_CHARS_PER_BATCH);
    let total_batches = batches.len();

    info!(
        "Starting LLM terminology proofreading for meeting {}: {} segments in {} batches using {}/{} ({} vocab entries)",
        meeting_id,
        rows.len(),
        total_batches,
        provider_str,
        model_name,
        clean_vocab.len()
    );

    emit_progress(
        &app,
        &meeting_id,
        0,
        total_batches,
        5,
        format!("正在准备术语校对（共 {} 个批次）...", total_batches),
    );

    let mut pending_updates: Vec<(String, String)> = Vec::new();
    let mut skipped_batches = 0usize;

    for (batch_idx, batch) in batches.iter().enumerate() {
        if cancel_token.is_cancelled() {
            return Err("已取消术语校对".to_string());
        }

        let current_batch = batch_idx + 1;
        let pct = ((batch_idx * 90) / total_batches.max(1) + 5).min(95) as u8;
        emit_progress(
            &app,
            &meeting_id,
            current_batch,
            total_batches,
            pct,
            format!("正在校对第 {}/{} 批转录片段...", current_batch, total_batches),
        );

        let (system_prompt, user_prompt) = build_prompts(&clean_industries, &clean_vocab, clean_meeting_context.as_deref(), batch);

        let completion = generate_summary(
            &client,
            &provider,
            &model_name,
            &final_api_key,
            &system_prompt,
            &user_prompt,
            ollama_endpoint.as_deref(),
            custom_openai_endpoint.as_deref(),
            custom_openai_max_tokens,
            custom_openai_temperature.or(Some(0.1)),
            custom_openai_top_p,
            app_data_dir.as_ref(),
            Some(&cancel_token),
        )
        .await
        .map_err(|e| {
            if cancel_token.is_cancelled() || e.contains("cancelled") {
                "已取消术语校对".to_string()
            } else {
                format!("第 {}/{} 批术语校对调用模型失败：{}", current_batch, total_batches, e)
            }
        })?;

        match parse_proofread_updates(&completion.content, batch.len()) {
            Ok(updates) => {
                for (local_idx, corrected_text) in updates {
                    let row = &batch[local_idx];
                    if row.transcript.trim() != corrected_text {
                        pending_updates.push((row.id.clone(), corrected_text));
                    }
                }
            }
            Err(parse_err) => {
                warn!(
                    "Batch {}/{} terminology proofread returned unparseable output ({}); keeping original segments",
                    current_batch, total_batches, parse_err
                );
                skipped_batches += 1;
            }
        }
    }

    if cancel_token.is_cancelled() {
        return Err("已取消术语校对".to_string());
    }

    emit_progress(
        &app,
        &meeting_id,
        total_batches,
        total_batches,
        96,
        format!("正在保存 {} 条校对后的转录片段...", pending_updates.len()),
    );

    let updated_segments = apply_transcript_updates(pool, &meeting_id, &pending_updates)
        .await
        .map_err(|e| format!("保存校对结果失败：{}", e))?;

    emit_progress(
        &app,
        &meeting_id,
        total_batches,
        total_batches,
        100,
        format!("术语校对完成，已修正 {} 条片段", updated_segments),
    );

    info!(
        "Completed LLM terminology proofreading for meeting {}: updated {}/{} segments (skipped {} batches)",
        meeting_id,
        updated_segments,
        rows.len(),
        skipped_batches
    );

    Ok(ProofreadResult {
        meeting_id,
        total_segments: rows.len(),
        updated_segments,
        skipped_batches,
        provider: provider_str,
        model: model_name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[test]
    fn test_build_prompts_includes_meeting_context_when_present() {
        let rows = vec![TranscriptRow {
            id: "t1".to_string(),
            transcript: "今天讨论一下 mio 接口".to_string(),
        }];
        let (_, with_ctx) = build_prompts(
            &["半导体与电子制造".to_string()],
            &["MES".to_string(), "MIO".to_string()],
            Some("会议主题：MES 与 MIO 系统接口梳理\n参会人：张三、李四"),
            &rows,
        );
        assert!(with_ctx.contains("【会议主题与背景】"));
        assert!(with_ctx.contains("MES 与 MIO 系统接口梳理"));

        let (_, without_ctx) = build_prompts(
            &["半导体与电子制造".to_string()],
            &["MES".to_string()],
            None,
            &rows,
        );
        assert!(!without_ctx.contains("【会议主题与背景】"));
    }

    #[test]
    fn test_build_batches_respects_limits() {
        let rows: Vec<TranscriptRow> = (0..5)
            .map(|i| TranscriptRow {
                id: format!("t-{}", i),
                transcript: "a".repeat(40),
            })
            .collect();

        // Split by max_segments = 2
        let by_count = build_batches(&rows, 2, 10_000);
        assert_eq!(by_count.len(), 3);
        assert_eq!(by_count[0].len(), 2);
        assert_eq!(by_count[1].len(), 2);
        assert_eq!(by_count[2].len(), 1);

        // Split by max_chars = 90 (2 segments = 80 chars, 3rd would be 120)
        let by_chars = build_batches(&rows, 10, 90);
        assert_eq!(by_chars.len(), 3);
        assert_eq!(by_chars[0].len(), 2);
        assert_eq!(by_chars[1].len(), 2);
        assert_eq!(by_chars[2].len(), 1);
    }

    #[test]
    fn test_parse_proofread_updates_clean_and_fenced_json() {
        let raw = r#"```json
[{"i": 0, "t": "我们用 MES 和 PCB 系统对接"}, {"i": 2, "t": "Mask 文档叫 COA"}]
```"#;
        let parsed = parse_proofread_updates(raw, 4).unwrap();
        assert_eq!(
            parsed,
            vec![
                (0, "我们用 MES 和 PCB 系统对接".to_string()),
                (2, "Mask 文档叫 COA".to_string()),
            ]
        );
    }

    #[test]
    fn test_parse_proofread_updates_handles_think_block_and_object_wrapper() {
        let raw = r#"<think>检查词表后发现第1段有谐音错误</think>
{"updates": [{"index": 1, "text": "SRC 分批与异常处理"}]}"#;
        let parsed = parse_proofread_updates(raw, 3).unwrap();
        assert_eq!(parsed, vec![(1, "SRC 分批与异常处理".to_string())]);
    }

    #[test]
    fn test_parse_proofread_updates_ignores_out_of_bounds_and_empty() {
        let raw = r#"[{"i": 0, "t": "   "}, {"i": 5, "t": "越界"}, {"i": 1, "t": "DMP 系统"}]"#;
        let parsed = parse_proofread_updates(raw, 2).unwrap();
        assert_eq!(parsed, vec![(1, "DMP 系统".to_string())]);
    }

    #[tokio::test]
    async fn test_apply_updates_preserves_timestamps_and_speakers() {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();

        sqlx::query(
            "CREATE TABLE meetings (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, folder_path TEXT)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE TABLE transcripts (id TEXT PRIMARY KEY, meeting_id TEXT, transcript TEXT, timestamp TEXT, audio_start_time REAL, audio_end_time REAL, duration REAL, speaker TEXT)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES ('m1', '测试', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')")
            .execute(&pool)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, duration, speaker)
             VALUES ('t1', 'm1', '马斯克文档叫coa', '00:10', 10.5, 14.2, 3.7, '张三'),
                    ('t2', 'm1', '保持不变的段落', '00:20', 20.0, 25.0, 5.0, '李四')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let affected = apply_transcript_updates(
            &pool,
            "m1",
            &[("t1".to_string(), "Mask 文档叫 COA".to_string())],
        )
        .await
        .unwrap();
        assert_eq!(affected, 1);

        let row: (String, String, f64, f64, f64, String) = sqlx::query_as(
            "SELECT transcript, timestamp, audio_start_time, audio_end_time, duration, speaker FROM transcripts WHERE id = 't1'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.0, "Mask 文档叫 COA");
        assert_eq!(row.1, "00:10");
        assert!((row.2 - 10.5).abs() < 1e-6);
        assert!((row.3 - 14.2).abs() < 1e-6);
        assert!((row.4 - 3.7).abs() < 1e-6);
        assert_eq!(row.5, "张三");

        let untouched: (String,) =
            sqlx::query_as("SELECT transcript FROM transcripts WHERE id = 't2'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(untouched.0, "保持不变的段落");
    }
}
