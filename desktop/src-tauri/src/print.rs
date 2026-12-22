//! Writing the page as a PDF. What prints is decided by the front end (print.js, styles.css).

use crate::error::{AppError, AppResult};
use std::path::Path;
use tauri::WebviewWindow;

#[cfg(windows)]
pub async fn to_pdf(window: &WebviewWindow, path: &Path, letter: bool) -> AppResult<()> {
    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7};
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, HSTRING};

    let io = |message: String| AppError::new("io", message);
    let path = HSTRING::from(path);
    let (sender, mut receiver) = tauri::async_runtime::channel::<Result<bool, String>>(1);
    let done = sender.clone();
    let start = move |webview: PlatformWebview| -> windows_core::Result<()> {
        // SAFETY: COM calls on the web view's own thread, on objects it has just given out.
        unsafe {
            let settings = webview.environment().cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
            let (width, height) = if letter { (8.5, 11.0) } else { (8.27, 11.69) };
            settings.SetPageWidth(width)?;
            settings.SetPageHeight(height)?;
            settings.SetShouldPrintBackgrounds(true)?;
            let page = webview.controller().CoreWebView2()?.cast::<ICoreWebView2_7>()?;
            let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
                let _ = done.try_send(result.map(|_| written).map_err(|e| e.to_string()));
                Ok(())
            }));
            page.PrintToPdf(&path, &settings, &handler)
        }
    };
    window
        .with_webview(move |webview| {
            if let Err(err) = start(webview) {
                let _ = sender.try_send(Err(err.to_string()));
            }
        })
        .map_err(|e| io(e.to_string()))?;
    match receiver.recv().await {
        Some(Ok(true)) => Ok(()),
        Some(Ok(false)) => Err(io("the PDF could not be written".into())),
        Some(Err(message)) => Err(io(message)),
        None => Err(io("the window closed".into())),
    }
}

/// Elsewhere the print dialog has "Print to File"; the front end opens it instead.
#[cfg(not(windows))]
pub async fn to_pdf(_: &WebviewWindow, _: &Path, _: bool) -> AppResult<()> {
    Err(AppError::new("io", "only on Windows"))
}
