use std::{
    env,
    fs::{self, File},
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
    time::Duration,
};

use base64::{display::Base64Display, engine::general_purpose::STANDARD};
use url::Url;

// Base64-encoded chunks must leave room for metadata under the 1 MiB OSC limit.
const ITERM_CHUNK_BYTES: usize = 780_000;

pub fn generating<T>(render: impl FnOnce() -> T) -> T {
    if !interactive(io::stderr()) {
        eprintln!("Generating ...");
        return render();
    }

    let color = env::var_os("NO_COLOR").is_none();
    thread::scope(|scope| {
        let (done, frames) = mpsc::channel::<()>();
        scope.spawn(move || {
            for frame in ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
                .into_iter()
                .cycle()
            {
                let mut stderr = io::stderr();
                let _ = if color {
                    write!(stderr, "\r\x1b[36m{frame}\x1b[0m Generating ...")
                } else {
                    write!(stderr, "\r{frame} Generating ...")
                };
                let _ = stderr.flush();
                if frames.recv_timeout(Duration::from_millis(80))
                    != Err(mpsc::RecvTimeoutError::Timeout)
                {
                    let _ = write!(stderr, "\r\x1b[K");
                    let _ = stderr.flush();
                    break;
                }
            }
        });
        let result = render();
        drop(done);
        result
    })
}

pub fn present(png: &[u8], elapsed: Duration, output: &Path, explicit: bool) -> super::Result<()> {
    let timing = format!("Rendered in {:.1}ms", elapsed.as_secs_f64() * 1000.0);
    if explicit && output.as_os_str() == "-" {
        eprintln!("{timing}");
        return write_png(png, output);
    }

    let saved = if explicit {
        write_png(png, output)?;
        output.to_owned()
    } else {
        save_default(png, output)?
    };

    let stdout = io::stdout();
    let interactive = interactive(stdout.lock());
    if !explicit
        && interactive
        && let Some(protocol) = Graphics::detect()
    {
        let columns = terminal_size::terminal_size()
            .map_or(64, |(width, _)| width.0.saturating_sub(1).clamp(1, 64));
        protocol.write(&mut stdout.lock(), png, columns)?;
    }

    eprintln!("{timing}");
    writeln!(
        stdout.lock(),
        "Saved to {}",
        file_label(&saved, interactive)
    )?;
    Ok(())
}

pub fn write_png(png: &[u8], output: &Path) -> super::Result<()> {
    if output.as_os_str() == "-" {
        io::stdout().lock().write_all(png)?;
    } else {
        fs::write(output, png).map_err(|error| save_error(output, error))?;
    }
    Ok(())
}

fn save_default(png: &[u8], output: &Path) -> io::Result<PathBuf> {
    let stem = output.file_stem().unwrap_or_default().to_string_lossy();
    let mut path = output.to_owned();
    let mut suffix = 2u64;
    loop {
        match File::create_new(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(png) {
                    drop(file);
                    let _ = fs::remove_file(&path);
                    return Err(save_error(&path, error));
                }
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                path.set_file_name(format!("{stem}-{suffix}.png"));
                suffix += 1;
            }
            Err(error) => return Err(save_error(&path, error)),
        }
    }
}

fn save_error(path: &Path, error: io::Error) -> io::Error {
    let path = file_label(path, false);
    io::Error::new(
        error.kind(),
        format!(
            "Could not save {path} ({error}). Check that the folder exists and is writable, or choose another path with --output."
        ),
    )
}

fn interactive(stream: impl IsTerminal) -> bool {
    stream.is_terminal() && env::var_os("TERM").is_none_or(|term| term != "dumb")
}

fn file_label(path: &Path, hyperlink: bool) -> String {
    let label = path.to_string_lossy();
    let label = if label.chars().any(char::is_control) {
        label.escape_debug().to_string()
    } else {
        label.into_owned()
    };
    if hyperlink
        && let Ok(absolute) = std::path::absolute(path)
        && let Ok(url) = Url::from_file_path(absolute)
    {
        return format!("\x1b]8;;{url}\x1b\\{label}\x1b]8;;\x1b\\");
    }
    label
}

enum Graphics {
    Kitty,
    ITerm { multipart: bool },
    Sixel,
}

impl Graphics {
    fn detect() -> Option<Self> {
        let term = env::var("TERM").unwrap_or_default();
        if env::var_os("TMUX").is_some()
            || env::var_os("STY").is_some()
            || term.starts_with("screen")
            || term.starts_with("tmux")
        {
            return None;
        }
        // shortcut: known terminals only, probe when supporting more emulators or multiplexers.
        match (env::var("TERM_PROGRAM").as_deref(), term.as_str()) {
            (Ok("iTerm.app"), _) => {
                let version = env::var("TERM_PROGRAM_VERSION").unwrap_or_default();
                let mut parts = version.split('.').map(|part| part.parse::<u16>().ok());
                let multipart = parts
                    .next()
                    .flatten()
                    .zip(parts.next().flatten())
                    .is_some_and(|v| v >= (3, 5));
                Some(Self::ITerm { multipart })
            }
            (Ok("WezTerm"), _) => Some(Self::ITerm { multipart: false }),
            (Ok("ghostty" | "kitty" | "WarpTerminal"), _)
            | (_, "xterm-kitty" | "xterm-ghostty") => Some(Self::Kitty),
            (_, "foot" | "foot-extra" | "mlterm") => Some(Self::Sixel),
            (_, term) if term.ends_with("-sixel") => Some(Self::Sixel),
            _ => None,
        }
    }

    fn write(&self, out: &mut impl Write, png: &[u8], columns: u16) -> io::Result<()> {
        match self {
            Self::Kitty => {
                // Each APC carries at most 4096 base64 bytes, or 3072 PNG bytes.
                let mut chunks = png.chunks(3072).peekable();
                let mut metadata = format!("a=T,f=100,q=2,c={columns},");
                while let Some(chunk) = chunks.next() {
                    let more = u8::from(chunks.peek().is_some());
                    write!(
                        out,
                        "\x1b_G{metadata}m={more};{}\x1b\\",
                        Base64Display::new(chunk, &STANDARD)
                    )?;
                    metadata.clear();
                }
                writeln!(out)?;
            }
            Self::ITerm { .. } if png.len() <= ITERM_CHUNK_BYTES => {
                writeln!(
                    out,
                    "\x1b]1337;File=inline=1;width={columns}:{}\x07",
                    Base64Display::new(png, &STANDARD)
                )?;
            }
            Self::ITerm { multipart: true } => {
                write!(out, "\x1b]1337;MultipartFile=inline=1;width={columns}\x07")?;
                for chunk in png.chunks(ITERM_CHUNK_BYTES) {
                    write!(
                        out,
                        "\x1b]1337;FilePart={}\x07",
                        Base64Display::new(chunk, &STANDARD)
                    )?;
                }
                writeln!(out, "\x1b]1337;FileEnd\x07")?;
            }
            // shortcut: skip previews above the OSC limit on clients without multipart.
            Self::ITerm { multipart: false } => return Ok(()),
            Self::Sixel => {
                use icy_sixel::{
                    DiffusionMethod, MethodForLargest, MethodForRep, PixelFormat, Quality,
                    sixel_string,
                };

                let Ok(image) = image::load_from_memory_with_format(png, image::ImageFormat::Png)
                else {
                    return Ok(());
                };
                // shortcut: estimate Sixel preview width at 8 px per cell until pixel sizing is available.
                let width = image.width().min(u32::from(columns) * 8);
                let image = image
                    .resize(width, image.height(), image::imageops::FilterType::Triangle)
                    .to_rgb8();
                let Ok(encoded) = sixel_string(
                    image.as_raw(),
                    image.width() as i32,
                    image.height() as i32,
                    PixelFormat::RGB888,
                    DiffusionMethod::FS,
                    MethodForLargest::Auto,
                    MethodForRep::Auto,
                    Quality::HIGH,
                ) else {
                    return Ok(());
                };
                writeln!(out, "{encoded}")?;
            }
        }
        out.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn kitty_chunks_preserve_the_png_bytes() {
        let png = [0x42; 3100];
        let mut output = Vec::new();
        Graphics::Kitty.write(&mut output, &png, 64).unwrap();
        let output = std::str::from_utf8(&output).unwrap();
        let (first, last) = output.split_once("\x1b\\\x1b_Gm=0;").unwrap();
        let first = first.strip_prefix("\x1b_Ga=T,f=100,q=2,c=64,m=1;").unwrap();
        let last = last.strip_suffix("\x1b\\\n").unwrap();
        assert_eq!(first.len(), 4096);
        assert_eq!(STANDARD.decode(format!("{first}{last}")).unwrap(), png);
    }

    #[test]
    fn large_iterm_images_use_multipart_when_available() {
        let png = vec![0x42; ITERM_CHUNK_BYTES + 1];
        let mut output = Vec::new();
        Graphics::ITerm { multipart: false }
            .write(&mut output, &png, 64)
            .unwrap();
        assert!(output.is_empty());
        Graphics::ITerm { multipart: true }
            .write(&mut output, &png, 64)
            .unwrap();
        let output = std::str::from_utf8(&output).unwrap();
        let payload = output
            .split('\x07')
            .filter_map(|part| part.strip_prefix("\x1b]1337;FilePart="))
            .collect::<String>();
        assert_eq!(STANDARD.decode(payload).unwrap(), png);
    }

    #[test]
    fn saved_link_uses_an_encoded_absolute_file_url() {
        let path = Path::new("skyshot #1.png");
        let linked = file_label(path, true);
        assert!(linked.starts_with("\x1b]8;;file://"));
        assert!(linked.ends_with("/skyshot%20%231.png\x1b\\skyshot #1.png\x1b]8;;\x1b\\"));
        assert_eq!(file_label(path, false), "skyshot #1.png");
    }
}
