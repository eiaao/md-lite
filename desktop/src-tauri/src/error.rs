//! The `{ code, message }` every command rejects with (contract: "失败时 reject 一个 { code, message }").

use crate::disk::Baseline;
use crate::encoding::Encoding;
use serde::Serialize;
use std::io;

#[derive(Debug, Serialize)]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
    /// Only on `conflict`: the file as it is on disk now (`null` when it is gone).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk: Option<Option<Baseline>>,
    /// Only on `unencodable`: the encodings that hold the text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encodings: Option<Vec<Encoding>>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        AppError { code, message: message.into(), disk: None, encodings: None }
    }

    pub fn conflict(disk: Option<Baseline>) -> Self {
        AppError { code: "conflict", message: "the file on disk differs from the expected version".into(), disk: Some(disk), encodings: None }
    }

    pub fn unencodable(encodings: Vec<Encoding>) -> Self {
        AppError { encodings: Some(encodings), ..Self::new("unencodable", "the text has characters its encoding does not") }
    }

    pub fn stale(message: impl Into<String>) -> Self {
        Self::new("stale", message)
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid-argument", message)
    }

    /// Adds the path or step to an I/O failure, keeping the code the kind maps to.
    pub fn io_at(err: io::Error, context: impl std::fmt::Display) -> Self {
        let mut error = AppError::from(err);
        error.message = format!("{context}: {}", error.message);
        error
    }
}

impl From<io::Error> for AppError {
    fn from(err: io::Error) -> Self {
        let code = match err.kind() {
            io::ErrorKind::NotFound => "not-found",
            io::ErrorKind::PermissionDenied => "permission-denied",
            io::ErrorKind::AlreadyExists => "already-exists",
            _ => "io",
        };
        AppError::new(code, err.to_string())
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
