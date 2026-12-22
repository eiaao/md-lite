//! Opening a folder in a terminal, and running a script or a code block (macOS Terminal.swift).
//! The front end asks before every run and never offers one for text from the web. A run is not
//! interactive: its input is closed, so a command that waits for the keyboard ends.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// A program by its name on the PATH. The alias of a Store app (Windows Terminal, PowerShell) is
/// a link that cannot be followed, so only its presence is asked.
fn on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(name)).find(|file| fs::symlink_metadata(file).is_ok())
}

/// A program of Git for Windows, `inside` its folder. Never the `bash.exe` of Windows itself: that
/// one is WSL, another system with other paths.
#[cfg(windows)]
fn in_git(inside: &str) -> Option<PathBuf> {
    // git.exe is in `cmd`, `bin` or `mingw64\bin`.
    let beside = on_path("git.exe").into_iter().flat_map(|git| git.ancestors().skip(2).take(2).map(Path::to_path_buf).collect::<Vec<_>>());
    let usual = [("ProgramFiles", "Git"), ("LOCALAPPDATA", "Programs\\Git")].into_iter().filter_map(|(root, folder)| Some(PathBuf::from(std::env::var_os(root)?).join(folder)));
    beside.chain(usual).map(|root| root.join(inside)).find(|file| file.is_file())
}

// ---------------------------------------------------------------- terminals

#[derive(Debug, Clone, Serialize)]
pub struct Terminal {
    id: &'static str,
    name: &'static str,
    #[serde(skip)]
    program: PathBuf,
}

/// The terminals installed here, the preferred one first.
#[cfg(windows)]
pub fn terminals() -> Vec<Terminal> {
    let known = [
        ("wt", "Windows Terminal", on_path("wt.exe")),
        ("pwsh", "PowerShell", on_path("pwsh.exe")),
        ("powershell", "Windows PowerShell", on_path("powershell.exe")),
        ("git-bash", "Git Bash", in_git("git-bash.exe")),
        ("cmd", "CMD", on_path("cmd.exe")),
    ];
    known.into_iter().filter_map(|(id, name, program)| Some(Terminal { id, name, program: program? })).collect()
}

#[cfg(not(windows))]
pub fn terminals() -> Vec<Terminal> {
    let known = [
        ("x-terminal-emulator", "Terminal"), ("gnome-terminal", "GNOME Terminal"), ("ptyxis", "Ptyxis"), ("konsole", "Konsole"),
        ("ghostty", "Ghostty"), ("kitty", "kitty"), ("alacritty", "Alacritty"), ("xterm", "XTerm"),
    ];
    known.into_iter().filter_map(|(id, name)| Some(Terminal { id, name, program: on_path(id)? })).collect()
}

/// Opens `folder` in the chosen terminal, or the first there is.
pub fn open(folder: &Path, chosen: Option<&str>) -> AppResult<()> {
    let all = terminals();
    let terminal = all.iter().find(|t| Some(t.id) == chosen).or(all.first()).ok_or_else(|| AppError::new("not-found", "no terminal"))?;
    let mut command = Command::new(&terminal.program);
    command.current_dir(folder);
    if terminal.id == "wt" {
        // Not the path itself: Windows Terminal takes a `;` in it for the start of another command.
        command.args(["-d", "."]);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x10;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    command.spawn().map_err(|e| AppError::io_at(e, terminal.name))?;
    Ok(())
}

// ---------------------------------------------------------------- running

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shell {
    Shell,
    Powershell,
}

#[cfg(windows)]
fn bash() -> AppResult<PathBuf> {
    in_git("bin\\bash.exe").ok_or_else(|| AppError::new("no-bash", "Git for Windows"))
}

#[cfg(not(windows))]
fn bash() -> AppResult<PathBuf> {
    on_path("bash").ok_or_else(|| AppError::new("no-bash", "bash"))
}

/// The command that runs the script `file`, whose text is `text`, with the interpreter it asks for.
fn command(shell: Shell, file: &Path, text: &str) -> AppResult<Command> {
    let mut command = match shell {
        Shell::Shell => {
            let interpreter = text.lines().next().and_then(|line| line.strip_prefix("#!")).map_or("bash", str::trim);
            let mut command = Command::new(bash()?);
            // A login shell has the PATH people set in their profile; without this it would also go home.
            command.env("CHERE_INVOKING", "1");
            command.args(["-l", "-c", &format!("{interpreter} \"$0\"")]).arg(file.to_string_lossy().replace('\\', "/"));
            command
        }
        Shell::Powershell => {
            let program = on_path("pwsh.exe").or_else(|| on_path("powershell.exe")).or_else(|| on_path("pwsh"));
            let mut command = Command::new(program.ok_or_else(|| AppError::new("not-found", "PowerShell"))?);
            // Scripts are off by default on Windows; the user has just agreed to this one.
            command.args(["-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(file);
            command
        }
    };
    command.env("TERM", "dumb").env("NO_COLOR", "1").stdin(Stdio::null());
    Ok(command)
}

/// The processes a run started, so stopping it stops all of them.
#[cfg(windows)]
struct Group(windows_sys::Win32::Foundation::HANDLE);

// SAFETY: a job handle may be used from any thread.
#[cfg(windows)]
unsafe impl Send for Group {}
#[cfg(windows)]
unsafe impl Sync for Group {}

#[cfg(windows)]
impl Group {
    fn prepare(command: &mut Command) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    fn of(child: &std::process::Child) -> io::Result<Group> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
        // SAFETY: the job is owned by the new Group, and the child's handle is open while borrowed.
        unsafe {
            let job = Group(CreateJobObjectW(std::ptr::null(), std::ptr::null()));
            if job.0.is_null() || AssignProcessToJobObject(job.0, child.as_raw_handle()) == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    fn stop(&self) {
        // SAFETY: the handle is open until the Group is dropped.
        unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1) };
    }
}

#[cfg(windows)]
impl Drop for Group {
    fn drop(&mut self) {
        // SAFETY: closed only here. What the script left running goes on.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}

#[cfg(unix)]
struct Group(u32);

#[cfg(unix)]
impl Group {
    fn prepare(command: &mut Command) {
        std::os::unix::process::CommandExt::process_group(command, 0);
    }

    fn of(child: &std::process::Child) -> io::Result<Group> {
        Ok(Group(child.id()))
    }

    fn stop(&self) {
        let _ = Command::new("kill").args(["-TERM", "--", &format!("-{}", self.0)]).status();
    }
}

/// What a run says, in order; `Ended` may come before the last of the output of what it left running.
#[derive(Debug, Clone, PartialEq)]
pub enum Said {
    Output(String),
    Ended(Option<i32>),
}

/// The runs going on, by the id the front end gave them.
#[derive(Clone, Default)]
pub struct Runs(Arc<Mutex<HashMap<String, Arc<Group>>>>);

impl Runs {
    /// Runs `text`: the script `path`, or a code block when there is none.
    pub fn start(&self, id: &str, shell: Shell, text: &str, path: Option<&Path>, folder: &Path, say: impl Fn(Said) + Send + Sync + 'static) -> AppResult<()> {
        // A block goes through a file of its own: a command line has a length limit and quoting rules.
        let scratch = std::env::temp_dir().join(format!("mdlite-run-{}", uuid::Uuid::new_v4()));
        let started = match path {
            Some(path) => spawn(command(shell, path, text)?, folder),
            None => {
                fs::create_dir(&scratch).map_err(|e| AppError::io_at(e, scratch.display()))?;
                block(&scratch, shell, text).and_then(|command| spawn(command, folder))
            }
        };
        let clean = move || {
            if scratch.exists() {
                if let Err(err) = fs::remove_dir_all(&scratch) {
                    eprintln!("MD Lite CN: {}: {err}", scratch.display());
                }
            }
        };
        let (mut child, group, output) = match started {
            Ok(started) => started,
            Err(err) => {
                clean();
                return Err(err);
            }
        };
        self.0.lock().expect("runs").insert(id.to_string(), Arc::new(group));
        let say = Arc::new(say);
        let (runs, id, ended) = (self.clone(), id.to_string(), say.clone());
        std::thread::spawn(move || relay(output, |text| say(Said::Output(text))));
        std::thread::spawn(move || {
            let status = child.wait().ok().and_then(|status| status.code());
            runs.0.lock().expect("runs").remove(&id);
            clean();
            ended(Said::Ended(status));
        });
        Ok(())
    }

    pub fn stop(&self, id: &str) {
        let group = self.0.lock().expect("runs").get(id).cloned();
        if let Some(group) = group {
            group.stop();
        }
    }
}

fn block(scratch: &Path, shell: Shell, text: &str) -> AppResult<Command> {
    let (name, start) = match shell {
        Shell::Shell => ("block.sh", ""),
        // Windows PowerShell takes a file without this mark for the system's own encoding.
        Shell::Powershell => ("block.ps1", "\u{feff}"),
    };
    let file = scratch.join(name);
    fs::write(&file, format!("{start}{text}\n")).map_err(|e| AppError::io_at(e, file.display()))?;
    command(shell, &file, text)
}

/// Starts it with everything it prints on one pipe.
fn spawn(mut command: Command, folder: &Path) -> AppResult<(std::process::Child, Group, io::PipeReader)> {
    let (reader, writer) = io::pipe()?;
    Group::prepare(&mut command);
    command.current_dir(folder).stdout(writer.try_clone()?).stderr(writer);
    let mut child = command.spawn().map_err(|e| AppError::io_at(e, command.get_program().display()))?;
    match Group::of(&child) {
        Ok(group) => Ok((child, group, reader)),
        Err(err) => {
            let _ = child.kill();
            Err(err.into())
        }
    }
}

/// How often what was printed is passed on, and how much of it at most: a flood keeps its end.
const PACE: Duration = Duration::from_millis(50);
const BURST: usize = 200_000;

fn relay(mut output: impl Read + Send + 'static, say: impl Fn(String)) {
    let (sender, receiver) = mpsc::sync_channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut bytes = [0; 16_384];
        while let Ok(read @ 1..) = output.read(&mut bytes) {
            if sender.send(bytes[..read].to_vec()).is_err() {
                return;
            }
        }
    });
    let mut decoder = Decoder::default();
    while let Ok(first) = receiver.recv() {
        let mut text = decoder.feed(&first);
        let until = Instant::now() + PACE;
        while let Ok(more) = receiver.recv_timeout(until.saturating_duration_since(Instant::now())) {
            text += &decoder.feed(&more);
            if text.len() > 2 * BURST {
                let start = (text.len() - BURST..).find(|&at| text.is_char_boundary(at));
                text.drain(..start.expect("the end is a boundary"));
            }
        }
        if !text.is_empty() {
            say(text);
        }
    }
    let rest = decode(&decoder.0);
    if !rest.is_empty() {
        say(rest);
    }
}

/// Bytes to text, a line at a time: a line that is not UTF-8 comes from a Windows program that
/// writes in the console's own code page. Holds the start of a line until it can be read.
#[derive(Default)]
struct Decoder(Vec<u8>);

impl Decoder {
    fn feed(&mut self, bytes: &[u8]) -> String {
        self.0.extend_from_slice(bytes);
        let end = self.0.iter().rposition(|&b| b == b'\n').map_or(0, |at| at + 1);
        let mut text: String = self.0[..end].split_inclusive(|&b| b == b'\n').map(decode).collect();
        self.0.drain(..end);
        // A prompt or a progress bar has no line break yet. An escape sequence may be incomplete.
        if !self.0.contains(&0x1b) {
            if let Ok(rest) = std::str::from_utf8(&self.0) {
                text += rest;
                self.0.clear();
            }
        }
        text
    }
}

fn decode(line: &[u8]) -> String {
    std::str::from_utf8(line).map_or_else(|_| console_text(line), str::to_string)
}

#[cfg(windows)]
fn console_text(line: &[u8]) -> String {
    use windows_sys::Win32::Globalization::{MultiByteToWideChar, CP_OEMCP};
    // A line is far shorter than i32::MAX, and never more UTF-16 units than bytes.
    let mut wide = vec![0u16; line.len()];
    // SAFETY: both buffers are given with their own lengths.
    let length = unsafe { MultiByteToWideChar(CP_OEMCP, 0, line.as_ptr(), line.len() as i32, wide.as_mut_ptr(), wide.len() as i32) };
    String::from_utf16_lossy(&wide[..length as usize])
}

#[cfg(not(windows))]
fn console_text(line: &[u8]) -> String {
    String::from_utf8_lossy(line).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything a run printed, and how it ended.
    fn run(shell: Shell, text: &str, path: Option<&Path>, folder: &Path) -> (String, Option<i32>) {
        let (sender, receiver) = mpsc::channel();
        Runs::default().start("run", shell, text, path, folder, move |said| { let _ = sender.send(said); }).unwrap();
        let (mut output, mut status) = (String::new(), None);
        // Ends when both threads are done with the sender.
        for said in receiver {
            match said {
                Said::Output(text) => output += &text,
                Said::Ended(code) => status = code,
            }
        }
        (output.replace("\r\n", "\n"), status)
    }

    #[test]
    fn a_block_runs_in_its_folder_with_its_input_closed() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("笔记 a;b");
        fs::create_dir(&folder).unwrap();
        let (output, status) = run(Shell::Shell, "basename \"$PWD\"\ncat\necho '\"quoted\" $5' >&2\nexit 3", None, &folder);
        assert_eq!((output.as_str(), status), ("笔记 a;b\n\"quoted\" $5\n", Some(3)));
    }

    #[test]
    fn a_script_runs_with_the_interpreter_it_asks_for() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("it's a script.sh");
        for (text, printed) in [("#!/bin/sh\necho \"$(basename \"$0\")\"\n", "it's a script.sh\n"), ("#!/usr/bin/env cat\nshown", "#!/usr/bin/env cat\nshown"), ("echo ${BASH_VERSION:+bash}", "bash\n")] {
            fs::write(&file, text).unwrap();
            assert_eq!(run(Shell::Shell, text, Some(&file), dir.path()), (printed.to_string(), Some(0)));
        }
    }

    #[test]
    fn a_failure_to_start_leaves_nothing_behind() {
        let runs = Runs::default();
        assert!(runs.start("run", Shell::Shell, "true", None, Path::new("/no/such/folder"), |_| ()).is_err());
        assert!(runs.0.lock().unwrap().is_empty());
    }

    #[test]
    fn stopping_ends_what_the_script_started() {
        let dir = tempfile::tempdir().unwrap();
        let (sender, receiver) = mpsc::channel();
        let runs = Runs::default();
        runs.start("run", Shell::Shell, "echo ready\nsleep 60 | sleep 60", None, dir.path(), move |said| { let _ = sender.send(said); }).unwrap();
        assert_eq!(receiver.recv_timeout(Duration::from_secs(20)).unwrap(), Said::Output("ready\n".into()));
        runs.stop("run");
        // The pipe closes only once the children are gone too, which ends the iterator.
        let started = Instant::now();
        assert!(receiver.iter().any(|said| matches!(said, Said::Ended(_))));
        assert!(started.elapsed() < Duration::from_secs(10));
        runs.stop("run");
    }

    #[test]
    fn a_flood_keeps_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let (output, status) = run(Shell::Shell, "seq 1 400000", None, dir.path());
        assert!(output.ends_with("399999\n400000\n"));
        assert_eq!(status, Some(0));
    }

    #[test]
    fn text_split_between_reads_is_put_together() {
        let mut decoder = Decoder::default();
        let bytes = "进度".as_bytes();
        assert_eq!(decoder.feed(&bytes[..4]), "");
        assert_eq!(decoder.feed(&bytes[4..]), "进度");
        assert_eq!(decoder.feed(b"\x1b[3"), "");
        assert_eq!(decoder.feed(b"1mred\n10%"), "\x1b[31mred\n10%");
    }

    #[cfg(windows)]
    #[test]
    fn powershell_blocks_run_too() {
        let dir = tempfile::tempdir().unwrap();
        let (output, status) = run(Shell::Powershell, "Write-Output ('é'.Length)\nexit 4", None, dir.path());
        assert_eq!((output.as_str(), status), ("1\n", Some(4)));
    }

    #[test]
    fn there_is_a_terminal_to_open() {
        if cfg!(windows) {
            assert!(terminals().iter().any(|t| t.id == "powershell"));
        }
    }
}
