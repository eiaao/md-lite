//! Reading documents from the web (macOS WebSources): one request per open, no cookies, nothing
//! kept. What comes back is only ever shown; the front end never offers to run it.

use crate::disk::MAX_TEXT;
use crate::error::{AppError, AppResult};
use reqwest::Client;
use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Serialize)]
pub struct Page {
    pub text: String,
    /// Where the text really came from, after redirects.
    pub source: String,
}

fn failed(err: reqwest::Error) -> AppError {
    // The error itself only says "error sending request"; the reason is further down.
    let mut reason: &dyn std::error::Error = &err;
    while let Some(source) = reason.source() {
        reason = source;
    }
    AppError::new("io", reason.to_string())
}

pub async fn fetch(url: &str) -> AppResult<Page> {
    let client = Client::builder().connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(20)).user_agent("DocDazi").build().map_err(failed)?;
    fetch_with(&client, url).await
}

async fn fetch_with(client: &Client, url: &str) -> AppResult<Page> {
    let request = client.get(url).header("Accept", "text/markdown, text/plain, */*;q=0.5");
    let mut response = request.send().await.map_err(failed)?;
    if !response.status().is_success() {
        return Err(AppError::new("http-status", response.status().as_u16().to_string()));
    }
    let source = response.url().to_string();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > MAX_TEXT {
            return Err(AppError::new("too-large", source));
        }
    }
    Ok(Page { text: decode(bytes).ok_or_else(|| AppError::new("not-text", source.clone()))?, source })
}

/// UTF-8, else Latin-1; `None` for anything with a NUL in it. Line breaks become `\n`.
fn decode(bytes: Vec<u8>) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes).unwrap_or_else(|err| err.into_bytes().into_iter().map(char::from).collect());
    Some(text.strip_prefix('\u{feff}').unwrap_or(&text).replace("\r\n", "\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Answers one request per response, in order.
    fn serve(responses: Vec<Vec<u8>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let _ = stream.write_all(&response);
            }
        });
        address
    }

    fn ok(body: &[u8]) -> Vec<u8> {
        [format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes(), body].concat()
    }

    fn get(url: &str) -> AppResult<Page> {
        // The computer's proxy has no business with these.
        tauri::async_runtime::block_on(fetch_with(&Client::builder().no_proxy().build().unwrap(), url))
    }

    #[test]
    fn a_page_is_its_text_and_where_it_came_from() {
        let rss = "<?xml version=\"1.0\"?>\r\n<rss><title>笔记</title></rss>";
        let address = serve(vec![b"HTTP/1.1 302 Found\r\nLocation: /real.xml\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(), ok(rss.as_bytes())]);
        let page = get(&format!("{address}/feed")).unwrap();
        assert_eq!(page.source, format!("{address}/real.xml"));
        assert_eq!(page.text, rss.replace("\r\n", "\n"));
    }

    #[test]
    fn what_cannot_be_read_says_why() {
        let address = serve(vec![b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(), ok(b"PNG\0\0"), ok(&vec![b'a'; MAX_TEXT as usize + 1])]);
        let error = get(&address).unwrap_err();
        assert_eq!((error.code, error.message.as_str()), ("http-status", "404"));
        assert_eq!(get(&address).unwrap_err().code, "not-text");
        assert_eq!(get(&address).unwrap_err().code, "too-large");
    }

    #[test]
    fn old_pages_are_latin_1() {
        assert_eq!(decode(b"caf\xe9".to_vec()).unwrap(), "café");
    }
}
