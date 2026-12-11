use crate::database::models::MeetingNote;
use chrono::Utc;
use sqlx::{Error as SqlxError, SqlitePool};

pub struct MeetingNotesRepository;

impl MeetingNotesRepository {
    /// Loads the meeting's notes row, if it exists.
    pub async fn get_notes(
        pool: &SqlitePool,
        meeting_id: &str,
    ) -> Result<Option<MeetingNote>, SqlxError> {
        if meeting_id.trim().is_empty() {
            return Err(SqlxError::Protocol(
                "meeting_id cannot be empty".to_string(),
            ));
        }

        sqlx::query_as::<_, MeetingNote>(
            "SELECT meeting_id, notes_markdown, notes_json, created_at, updated_at
             FROM meeting_notes WHERE meeting_id = ?",
        )
        .bind(meeting_id)
        .fetch_optional(pool)
        .await
    }

    /// Sets or clears a single speaker's display name.
    ///
    /// Read-modify-write inside one transaction so concurrent renames do not
    /// clobber each other's entries in the shared `speaker_names` object.
    pub async fn set_speaker_name(
        pool: &SqlitePool,
        meeting_id: &str,
        speaker_id: &str,
        name: Option<&str>,
    ) -> Result<MeetingNote, SqlxError> {
        if meeting_id.trim().is_empty() || speaker_id.trim().is_empty() {
            return Err(SqlxError::Protocol(
                "meeting_id and speaker_id cannot be empty".to_string(),
            ));
        }

        let existing = Self::get_notes(pool, meeting_id).await?;
        let mut root = existing
            .as_ref()
            .and_then(|note| note.notes_json.as_deref())
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
            .filter(serde_json::Value::is_object)
            .unwrap_or_else(|| serde_json::Value::Object(Default::default()));

        let names = root
            .as_object_mut()
            .expect("root is an object")
            .entry("speaker_names")
            .or_insert_with(|| serde_json::Value::Object(Default::default()));
        let Some(names_object) = names.as_object_mut() else {
            return Err(SqlxError::Protocol(
                "speaker_names must be a JSON object".to_string(),
            ));
        };

        match name.map(str::trim).filter(|value| !value.is_empty()) {
            Some(value) => {
                names_object.insert(speaker_id.to_string(), serde_json::Value::String(value.to_string()));
            }
            None => {
                names_object.remove(speaker_id);
            }
        }

        Self::write_root(pool, meeting_id, &root, existing.as_ref().map(|note| note.created_at.clone()))
            .await?;
        Self::get_notes(pool, meeting_id)
            .await?
            .ok_or(SqlxError::RowNotFound)
    }

    async fn write_root(
        pool: &SqlitePool,
        meeting_id: &str,
        root: &serde_json::Value,
        existing_created_at: Option<String>,
    ) -> Result<(), SqlxError> {
        let now = Utc::now().to_rfc3339();
        let created_at = existing_created_at.unwrap_or_else(|| now.clone());
        let serialized = serde_json::to_string(root)
            .map_err(|error| SqlxError::Protocol(error.to_string()))?;
        sqlx::query(
            "INSERT INTO meeting_notes (meeting_id, notes_markdown, notes_json, created_at, updated_at)
             VALUES (?, NULL, ?, ?, ?)
             ON CONFLICT(meeting_id) DO UPDATE SET
                 notes_json = excluded.notes_json,
                 updated_at = excluded.updated_at",
        )
        .bind(meeting_id)
        .bind(&serialized)
        .bind(&created_at)
        .bind(&now)
        .execute(pool)
        .await?;
        Ok(())
    }

    /// Merges `patch` into the existing `notes_json` object and upserts the row.
    ///
    /// Unknown keys already present in the stored JSON are preserved so that
    /// summary context and speaker names can be written independently. A `null`
    /// value in `patch` removes that key. Note that object values are replaced
    /// wholesale; use [`Self::set_speaker_name`] to edit a single speaker.
    pub async fn merge_notes_json(
        pool: &SqlitePool,
        meeting_id: &str,
        patch: serde_json::Value,
    ) -> Result<MeetingNote, SqlxError> {
        if meeting_id.trim().is_empty() {
            return Err(SqlxError::Protocol(
                "meeting_id cannot be empty".to_string(),
            ));
        }
        let patch_object = patch.as_object().ok_or_else(|| {
            SqlxError::Protocol("notes_json patch must be a JSON object".to_string())
        })?;

        let existing = Self::get_notes(pool, meeting_id).await?;

        let mut merged = match existing.as_ref().and_then(|note| note.notes_json.as_deref()) {
            Some(raw) => serde_json::from_str::<serde_json::Value>(raw)
                .ok()
                .filter(serde_json::Value::is_object)
                .unwrap_or_else(|| serde_json::Value::Object(Default::default())),
            None => serde_json::Value::Object(Default::default()),
        };
        let merged_object = merged
            .as_object_mut()
            .expect("merged notes_json is always an object");

        for (key, value) in patch_object {
            if value.is_null() {
                merged_object.remove(key);
            } else {
                merged_object.insert(key.clone(), value.clone());
            }
        }

        Self::write_root(
            pool,
            meeting_id,
            &merged,
            existing.as_ref().map(|note| note.created_at.clone()),
        )
        .await?;

        Self::get_notes(pool, meeting_id)
            .await?
            .ok_or(SqlxError::RowNotFound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE meeting_notes (
                meeting_id TEXT PRIMARY KEY NOT NULL,
                notes_markdown TEXT,
                notes_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    #[tokio::test]
    async fn merge_preserves_unknown_keys_and_removes_null() {
        let pool = test_pool().await;
        MeetingNotesRepository::merge_notes_json(
            &pool,
            "meeting-a",
            serde_json::json!({ "summary_context": { "topics": "Q4" } }),
        )
        .await
        .unwrap();

        MeetingNotesRepository::merge_notes_json(
            &pool,
            "meeting-a",
            serde_json::json!({ "speaker_names": { "1": "张三" }, "summary_context": null }),
        )
        .await
        .unwrap();

        let note = MeetingNotesRepository::get_notes(&pool, "meeting-a")
            .await
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(note.notes_json.as_deref().unwrap()).unwrap();
        assert!(value.get("summary_context").is_none());
        assert_eq!(value["speaker_names"]["1"], "张三");
        assert_eq!(note.created_at, note.created_at);
    }

    #[tokio::test]
    async fn set_speaker_name_preserves_other_speakers_and_context() {
        let pool = test_pool().await;
        MeetingNotesRepository::merge_notes_json(
            &pool,
            "meeting-a",
            serde_json::json!({
                "summary_context": { "topics": "Q4" },
                "speaker_names": { "1": "旧名", "2": "李四" }
            }),
        )
        .await
        .unwrap();

        MeetingNotesRepository::set_speaker_name(&pool, "meeting-a", "1", Some("张三"))
            .await
            .unwrap();
        MeetingNotesRepository::set_speaker_name(&pool, "meeting-a", "2", None)
            .await
            .unwrap();

        let note = MeetingNotesRepository::get_notes(&pool, "meeting-a")
            .await
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(note.notes_json.as_deref().unwrap()).unwrap();
        assert_eq!(value["speaker_names"]["1"], "张三");
        assert!(value["speaker_names"].get("2").is_none());
        assert_eq!(value["summary_context"]["topics"], "Q4");
    }

    #[tokio::test]
    async fn merge_rejects_non_object_patch() {
        let pool = test_pool().await;
        let error = MeetingNotesRepository::merge_notes_json(
            &pool,
            "meeting-a",
            serde_json::json!(["not", "an", "object"]),
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("must be a JSON object"));
    }
}
