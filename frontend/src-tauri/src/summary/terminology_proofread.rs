use crate::database::repositories::setting::SettingsRepository;
use crate::state::AppState;
use crate::summary::llm_client::{
    generate_summary_with_effort, LLMProvider, SummaryProgressState,
};
use chrono::Utc;
use log::{info, warn};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqlitePool};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

const MAX_SEGMENTS_PER_BATCH: usize = 60;
const MAX_CHARS_PER_BATCH: usize = 6000;
const PROOFREAD_CONCURRENCY: usize = 4;
const PROOFREAD_MAX_TOKENS: u32 = 16_384;
const PROOFREAD_REASONING_EFFORT: &str = "low";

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

fn lcs_length(a: &[char], b: &[char]) -> usize {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    let (cols, rows) = if a.len() >= b.len() { (b, a) } else { (a, b) };
    let mut prev = vec![0usize; cols.len() + 1];
    let mut curr = vec![0usize; cols.len() + 1];
    for &rc in rows {
        curr[0] = 0;
        for (j, &cc) in cols.iter().enumerate() {
            curr[j + 1] = if rc == cc {
                prev[j] + 1
            } else {
                prev[j + 1].max(curr[j])
            };
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[cols.len()]
}

/// Reject degenerate outputs (whole-paragraph rewrites, hallucinated continuations, or
/// corrupted streams) before overwriting ASR text. Terminology fixes only touch a few words.
pub(crate) fn is_plausible_correction(original: &str, corrected: &str) -> bool {
    let orig: Vec<char> = original.trim().chars().collect();
    let corr: Vec<char> = corrected.trim().chars().collect();
    if orig.is_empty() || corr.is_empty() || orig == corr {
        return false;
    }
    let max_allowed_diff = (orig.len() / 3).max(15);
    if orig.len().abs_diff(corr.len()) > max_allowed_diff {
        return false;
    }
    if orig.len().min(corr.len()) <= 12 {
        return true;
    }
    let lcs = lcs_length(&orig, &corr);
    2 * lcs * 100 >= (orig.len() + corr.len()) * 65
}

fn build_prompts(
    industry_names: &[String],
    vocabulary: &[String],
    meeting_context: Option<&str>,
    batch: &[TranscriptRow],
) -> (String, String) {
    let system_prompt = r#"你是一名专业的中文及中英混合会议语音转录术语校对助手。
你的唯一任务是根据用户提供的行业背景与术语词表，纠正语音识别（ASR）文本中明确的专业术语误识别、英文缩写拼写错误与同音误写。

必须严格遵守以下规则：
1. 只修正有明确把握的术语错误：原文与某个标准术语（或给定映射中的误写）在发音或拼写上高度相近，且替换后在语境中合理。典型正确修改如："Foup" -> "FOUP"、"OHB" -> "OHT"、"迈斯" -> "MES"。
2. 宁缺毋滥，严禁硬凑词表：不确定、发音差距大或按日常语境说得通的词一律不改。严禁把普通中文口语词（如"你们""后面""搜索""这个"）替换成英文缩写；严禁把无关英文单词（如"NOT"）替换成词表中的其他术语。
3. 除被修正的词语本身外，严禁改动其他任何文字：不得润色、改写、补全半句、增删标点或调整语序，保持原文措辞与长度基本不变。
4. 词表中带 > 或 => 的条目（如 "MASS>MES"）为指定纠错映射，仅在原文出现该误写或高度近音词且符合语境时应用。
5. 必须严格输出合法 JSON 数组，不要包含任何解释说明或 Markdown 文本。
6. 输出格式为：[{"i": 0, "t": "修正后的完整该段文本"}]，其中 i 为输入数组中的整数索引；只输出确实发生修改的片段，未修改的片段一律不输出；没有任何修改时直接输出 []。"#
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
        "{}【所属行业】\n{}\n\n【行业术语与纠错词表】\n{}\n\n【待校对转录片段（JSON 数组）】\n{}\n\n请仅输出有改动的片段组成的 JSON 数组（未改动片段绝不输出，无改动输出 []）：",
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
    if provider_str.is_empty() {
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
        model_name,
        custom_openai_endpoint,
        custom_openai_api_key,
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
                let resolved_model = if !cfg.model.trim().is_empty() {
                    cfg.model.trim().to_string()
                } else {
                    model_config.model.trim().to_string()
                };
                (
                    resolved_provider,
                    resolved_model,
                    Some(cfg.endpoint),
                    cfg.api_key,
                )
            }
            Ok(None) => {
                return Err("尚未保存自定义模型服务配置，请先在「设置 → 摘要」中完成配置".to_string());
            }
            Err(e) => return Err(format!("读取自定义模型配置失败：{}", e)),
        }
    } else {
        (
            provider.clone(),
            model_config.model.trim().to_string(),
            None,
            None,
        )
    };
    let provider = effective_provider;
    if model_name.is_empty() {
        return Err("尚未配置摘要模型名称，请先在「设置 → 模型设置」中选择模型".to_string());
    }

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
        "Starting LLM terminology proofreading for meeting {}: {} segments in {} batches using {}/{} ({} vocab entries, concurrency={})",
        meeting_id,
        rows.len(),
        total_batches,
        provider_str,
        model_name,
        clean_vocab.len(),
        PROOFREAD_CONCURRENCY
    );

    emit_progress(
        &app,
        &meeting_id,
        0,
        total_batches,
        5,
        format!("正在准备术语校对（共 {} 个批次，{} 路并发）...", total_batches, PROOFREAD_CONCURRENCY),
    );

    let client = Arc::new(client);
    let semaphore = Arc::new(Semaphore::new(PROOFREAD_CONCURRENCY));
    let clean_industries = Arc::new(clean_industries);
    let clean_vocab = Arc::new(clean_vocab);
    let clean_meeting_context = clean_meeting_context.map(Arc::new);
    let provider_shared = Arc::new(provider);
    let model_name_shared = Arc::new(model_name.clone());
    let custom_openai_endpoint = custom_openai_endpoint.map(Arc::new);

    // Outer Ok(Err(msg)) = fatal LLM/IO error; inner None = parse failed (skip batch).
    type BatchOutcome = Option<Vec<(String, String)>>;
    let batch_progress: Vec<Arc<SummaryProgressState>> = batches
        .iter()
        .map(|_| Arc::new(SummaryProgressState::new("术语校对")))
        .collect();
    let mut join_set: JoinSet<Result<(usize, BatchOutcome), String>> = JoinSet::new();
    for (batch_idx, batch) in batches.iter().enumerate() {
        let batch_owned: Vec<TranscriptRow> = batch.to_vec();
        let client = Arc::clone(&client);
        let permit_sem = Arc::clone(&semaphore);
        let cancel_token = cancel_token.clone();
        let provider = Arc::clone(&provider_shared);
        let model_name = Arc::clone(&model_name_shared);
        let api_key = final_api_key.clone();
        let ollama_endpoint = ollama_endpoint.clone();
        let custom_openai_endpoint = custom_openai_endpoint.clone();
        let app_data_dir = app_data_dir.clone();
        let industries = Arc::clone(&clean_industries);
        let vocab = Arc::clone(&clean_vocab);
        let meeting_ctx = clean_meeting_context.clone();
        let progress_state = Arc::clone(&batch_progress[batch_idx]);

        join_set.spawn(async move {
            let _permit = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => return Err("已取消术语校对".to_string()),
                permit = permit_sem.acquire_owned() => permit.map_err(|_| "术语校对并发许可已关闭".to_string())?,
            };
            if cancel_token.is_cancelled() {
                return Err("已取消术语校对".to_string());
            }

            let (system_prompt, user_prompt) = build_prompts(
                &industries,
                &vocab,
                meeting_ctx.as_deref().map(String::as_str),
                &batch_owned,
            );

            let completion = generate_summary_with_effort(
                &client,
                &provider,
                &model_name,
                &api_key,
                &system_prompt,
                &user_prompt,
                ollama_endpoint.as_deref(),
                custom_openai_endpoint.as_deref().map(String::as_str),
                Some(PROOFREAD_MAX_TOKENS),
                Some(0.1),
                None,
                app_data_dir.as_ref(),
                Some(&cancel_token),
                Some(progress_state.as_ref()),
                PROOFREAD_REASONING_EFFORT,
            )
            .await
            .map_err(|e| {
                if cancel_token.is_cancelled() || e.contains("cancelled") {
                    "已取消术语校对".to_string()
                } else {
                    format!("第 {}/{} 批术语校对调用模型失败：{}", batch_idx + 1, total_batches, e)
                }
            })?;

            match parse_proofread_updates(&completion.content, batch_owned.len()) {
                Ok(items) => {
                    let pairs: Vec<(String, String)> = items
                        .into_iter()
                        .filter_map(|(local_idx, text)| {
                            let row = &batch_owned[local_idx];
                            if row.transcript.trim() == text {
                                return None;
                            }
                            if !is_plausible_correction(&row.transcript, &text) {
                                warn!(
                                    "Batch {} seg {}: discarding implausible proofread rewrite ({} -> {} chars)",
                                    batch_idx + 1,
                                    local_idx,
                                    row.transcript.chars().count(),
                                    text.chars().count()
                                );
                                return None;
                            }
                            Some((row.id.clone(), text))
                        })
                        .collect();
                    Ok((batch_idx, Some(pairs)))
                }
                Err(parse_err) => {
                    warn!(
                        "Batch {}/{} terminology proofread returned unparseable output ({}); keeping original segments",
                        batch_idx + 1, total_batches, parse_err
                    );
                    Ok((batch_idx, None))
                }
            }
        });
    }

    let mut pending_updates: Vec<(String, String)> = Vec::new();
    let mut done_batches = 0usize;
    let mut skipped_batches = 0usize;
    let mut ticker = tokio::time::interval_at(
        tokio::time::Instant::now() + Duration::from_millis(1500),
        Duration::from_millis(1500),
    );
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                join_set.abort_all();
                return Err("已取消术语校对".to_string());
            }
            joined = join_set.join_next() => {
                let Some(joined) = joined else {
                    break;
                };
                if cancel_token.is_cancelled() {
                    join_set.abort_all();
                    return Err("已取消术语校对".to_string());
                }
                match joined {
                    Ok(Ok((_idx, outcome))) => {
                        match outcome {
                            Some(mut updates) => pending_updates.append(&mut updates),
                            None => skipped_batches += 1,
                        }
                    }
                    Ok(Err(err)) => {
                        join_set.abort_all();
                        return Err(err);
                    }
                    Err(join_err) => {
                        join_set.abort_all();
                        return Err(format!("术语校对并发任务异常终止：{}", join_err));
                    }
                }
                done_batches += 1;
                let pct = ((done_batches * 90) / total_batches.max(1) + 5).min(95) as u8;
                emit_progress(
                    &app,
                    &meeting_id,
                    done_batches,
                    total_batches,
                    pct,
                    format!("术语校对进行中（已完成 {}/{} 批）...", done_batches, total_batches),
                );
            }
            _ = ticker.tick(), if done_batches < total_batches => {
                let (mut visible_chars, mut thinking_chars) = (0usize, 0usize);
                for state in &batch_progress {
                    let (_, visible, thinking) = state.snapshot();
                    visible_chars += visible;
                    thinking_chars += thinking;
                }
                let pct = ((done_batches * 90) / total_batches.max(1) + 5).min(95) as u8;
                emit_progress(
                    &app,
                    &meeting_id,
                    done_batches,
                    total_batches,
                    pct,
                    format!(
                        "术语校对进行中（已完成 {}/{} 批 · 已输出 {} 字 / 思考 {} 字）...",
                        done_batches, total_batches, visible_chars, thinking_chars
                    ),
                );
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

    #[test]
    fn test_is_plausible_correction_accepts_term_fixes_and_rejects_rewrites() {
        // Short abbreviations / single-term replacements pass
        assert!(is_plausible_correction("mas", "MES"));
        assert!(is_plausible_correction("迈遁", "MES"));
        // Normal multi-term fix inside a longer sentence passes
        assert!(is_plausible_correction(
            "今天讨论 Foup 搬送和 MASS 派工接口的问题，以及良率数据上报流程是否正常",
            "今天讨论 FOUP 搬送和 MES 派工接口的问题，以及良率数据上报流程是否正常"
        ));
        // Unchanged / empty rejected
        assert!(!is_plausible_correction("保持不变", "保持不变"));
        assert!(!is_plausible_correction("保持不变", "   "));

        // Whole-paragraph hallucination with similar length rejected
        let orig = "这个接口调完之后会把数据同步到数据库里面去，然后机台那边收到回报以后再继续往下走下一步的流程";
        let corrupt = "对呀佛祖一化四果诸此形象慈悲为怀普度众生一切有为法如梦幻泡影如露亦如电应作如是观因缘和合而生";
        assert!(!is_plausible_correction(orig, corrupt));

        // Severe truncation / expansion rejected
        assert!(!is_plausible_correction(orig, "调完接口继续走"));
        assert!(!is_plausible_correction(orig, &format!("{}{}", orig, orig)));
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
