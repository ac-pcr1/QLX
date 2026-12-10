use qlx_native::profile::describe_mode;
use serde_json::Value;
use std::{
    env, fs,
    io::{self, Write},
    process::ExitCode,
};

const USAGE: &str =
    "Usage: qlx-profile <mode.json> | qlx-profile <show.qlx.json> <profile-id> <mode-id>";

fn inspect(args: &[std::ffi::OsString]) -> Result<bool, String> {
    let (path, selection) = match args {
        [path] => (path, None),
        [path, profile, mode] => (path, Some((profile, mode))),
        _ => return Err(USAGE.into()),
    };
    let bytes = fs::read(path).map_err(|error| format!("{}: {error}", path.to_string_lossy()))?;
    let json: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    let (raw, location) = if let Some((profile, mode)) = selection {
        let profile = profile.to_str().ok_or("Profile ID must be UTF-8")?;
        let mode = mode.to_str().ok_or("Mode ID must be UTF-8")?;
        let raw = json["profiles"][profile]["modes"]
            .get(mode)
            .ok_or_else(|| format!("No mode {profile}/{mode} in the show"))?;
        (raw, format!("{profile}/{mode}"))
    } else {
        (&json, "mode".into())
    };
    let view = describe_mode(raw, &location);
    let mut output = io::stdout().lock();
    serde_json::to_writer_pretty(&mut output, &view).map_err(|error| error.to_string())?;
    writeln!(output).map_err(|error| error.to_string())?;
    Ok(view.issues.is_empty())
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if matches!(args.as_slice(), [flag] if flag == "-h" || flag == "--help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    match inspect(&args) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}
