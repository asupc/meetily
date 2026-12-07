//! 返回给前端的稳定机器错误码。
//!
//! 前端对这些错误码做控制流判断（而不是匹配英文句子），因此界面文案改成中文后
//! 竞态处理、错误分类等逻辑不会静默失效。
//!
//! 这些字符串必须与 `frontend/src/lib/i18n/errorCodes.ts` 保持一致。

/// 录音已在进行中（重复启动）。
pub const RECORDING_ALREADY_IN_PROGRESS: &str = "ERR_RECORDING_ALREADY_IN_PROGRESS";

/// 模型/摘要模型下载已在进行中。
pub const DOWNLOAD_ALREADY_IN_PROGRESS: &str = "ERR_DOWNLOAD_ALREADY_IN_PROGRESS";

/// 导入已在进行中。
pub const IMPORT_ALREADY_IN_PROGRESS: &str = "ERR_IMPORT_ALREADY_IN_PROGRESS";

/// 重新转录已在进行中。
pub const RETRANSCRIPTION_ALREADY_IN_PROGRESS: &str = "ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS";

/// 录音启动超时（由前端 `recordingService.ts` 生成，这里仅作对照记录）。
pub const RECORDING_START_TIMED_OUT: &str = "ERR_RECORDING_START_TIMED_OUT";

/// 已保存的设备选择需要用户更新，payload 是设备角色（microphone / system-audio）。
pub const DEVICE_SELECTION_NEEDS_UPDATE: &str = "ERR_DEVICE_SELECTION_NEEDS_UPDATE";

/// 生成 `ERR_DEVICE_SELECTION_NEEDS_UPDATE:<role>`。
pub fn device_selection_needs_update(role: &str) -> String {
    format!("{}:{}", DEVICE_SELECTION_NEEDS_UPDATE, role)
}

/// 生成 `ERR_DOWNLOAD_ALREADY_IN_PROGRESS:<model>`。
pub fn download_already_in_progress(model: &str) -> String {
    format!("{}:{}", DOWNLOAD_ALREADY_IN_PROGRESS, model)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_codes_are_stable() {
        // 这些字面量被前端 errorCodes.ts 依赖，改动需同步前端。
        assert_eq!(RECORDING_ALREADY_IN_PROGRESS, "ERR_RECORDING_ALREADY_IN_PROGRESS");
        assert_eq!(DOWNLOAD_ALREADY_IN_PROGRESS, "ERR_DOWNLOAD_ALREADY_IN_PROGRESS");
        assert_eq!(IMPORT_ALREADY_IN_PROGRESS, "ERR_IMPORT_ALREADY_IN_PROGRESS");
        assert_eq!(
            RETRANSCRIPTION_ALREADY_IN_PROGRESS,
            "ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS"
        );
        assert_eq!(DEVICE_SELECTION_NEEDS_UPDATE, "ERR_DEVICE_SELECTION_NEEDS_UPDATE");
        assert_eq!(
            device_selection_needs_update("microphone"),
            "ERR_DEVICE_SELECTION_NEEDS_UPDATE:microphone"
        );
        assert_eq!(
            download_already_in_progress("small"),
            "ERR_DOWNLOAD_ALREADY_IN_PROGRESS:small"
        );
    }
}
