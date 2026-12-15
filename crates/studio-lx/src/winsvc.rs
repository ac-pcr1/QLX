//! Windows only: run the controller under the Service Control Manager.
//!
//!   studio-lx.exe --windows-service --conf=C:\ProgramData\QLX\lx.conf --log=C:\ProgramData\QLX\logs\studio-lx.log
//!
//! deploy/windows/install-service.ps1 registers it with that command line. The settings come from the --conf file
//! (src/svcconf.rs); any other option is the console's and wins over the file.
//! Stop and Shutdown from the SCM stop the controller the same way Ctrl+C does (log the stop, send sACN
//! stream-terminated so the other copy's output takes over at once). An exit code other than 0 is reported to the SCM
//! as a service-specific error, so the recovery actions (restart) run.
use std::ffi::OsString;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use windows_service::service::{ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult, ServiceStatusHandle};
use windows_service::{define_windows_service, service_dispatcher};

/// For a service that runs in its own process the SCM ignores this name; it is here for the dispatcher table.
const NAME: &str = "QLX";
/// Start-up log is rolled to .1 past this size, once per start.
const LOG_ROLL_BYTES: u64 = 20 * 1024 * 1024;

static ARGS: OnceLock<Vec<String>> = OnceLock::new();
static HANDLE: OnceLock<ServiceStatusHandle> = OnceLock::new();
static EXIT: AtomicI32 = AtomicI32::new(0);

define_windows_service!(ffi_service_main, service_main);

/// True when the command line asks for service mode.
pub fn wanted(argv: &[String]) -> bool { argv.iter().any(|a| a == "--windows-service") }

pub fn run(argv: Vec<String>) -> i32 {
    let log = argv.iter().find_map(|a| a.strip_prefix("--log=")).map(String::from);
    let conf = argv.iter().find_map(|a| a.strip_prefix("--conf=")).map(String::from);
    let argv: Vec<String> = argv.into_iter().filter(|a| a != "--windows-service" && !a.starts_with("--log=") && !a.starts_with("--conf=")).collect();
    if let Some(path) = &log { redirect_output(path); }
    // Settings file first, so a restart picks up an edit; options on the service's command line win over it.
    let argv = match &conf {
        None => argv,
        Some(path) => match std::fs::read_to_string(path) {
            Ok(text) => {
                let c = crate::svcconf::to_args(&crate::svcconf::parse(&text));
                if let Some(k) = c.pair_key { std::env::set_var("QLX_PAIR_KEY", k); }
                c.args.into_iter().chain(argv).collect()
            }
            Err(e) => { eprintln!("Cannot read service settings {}: {}", path, e); return 2; }
        },
    };
    let _ = ARGS.set(argv);
    match service_dispatcher::start(NAME, ffi_service_main) {
        Ok(()) => EXIT.load(Ordering::SeqCst),
        Err(e) => {
            eprintln!("--windows-service: not started by the Windows service manager ({}).\n\
                       Run without --windows-service in a console, or install it with deploy\\windows\\install-service.ps1.", e);
            2
        }
    }
}

fn status(state: ServiceState, code: i32) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: if state == ServiceState::Running { ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN } else { ServiceControlAccept::empty() },
        exit_code: if code == 0 { ServiceExitCode::Win32(0) } else { ServiceExitCode::ServiceSpecific(code as u32) },
        checkpoint: 0,
        wait_hint: if state == ServiceState::StopPending { Duration::from_secs(10) } else { Duration::ZERO },
        process_id: None,
    }
}

fn service_main(_args: Vec<OsString>) {
    let handler = service_control_handler::register(NAME, |control| match control {
        ServiceControl::Stop | ServiceControl::Shutdown => {
            if let Some(h) = HANDLE.get() { let _ = h.set_service_status(status(ServiceState::StopPending, 0)); }
            crate::app::request_stop();
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    });
    let handle = match handler { Ok(h) => h, Err(e) => { eprintln!("Cannot register with the service manager: {}", e); EXIT.store(2, Ordering::SeqCst); return; } };
    let _ = HANDLE.set(handle);
    let _ = handle.set_service_status(status(ServiceState::Running, 0));
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    println!("--- service start, unix time {} ---", started);
    let code = crate::app::run(ARGS.get().cloned().unwrap_or_default());
    println!("--- service stop, exit {} ---", code);
    EXIT.store(code, Ordering::SeqCst);
    let _ = handle.set_service_status(status(ServiceState::Stopped, code));
}

/// A service has no console: send stdout and stderr (start-up lines, station file warnings, errors) to a file.
/// Rust's std looks the handles up on every write, so replacing them here covers println!/eprintln! everywhere.
fn redirect_output(path: &str) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Console::{SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE};
    let p = std::path::Path::new(path);
    if let Some(dir) = p.parent() { let _ = std::fs::create_dir_all(dir); }
    if std::fs::metadata(p).map(|m| m.len() > LOG_ROLL_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(p, p.with_extension("log.1"));
    }
    let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(p) else { return };
    let h = f.as_raw_handle();
    unsafe {
        SetStdHandle(STD_OUTPUT_HANDLE, h as _);
        SetStdHandle(STD_ERROR_HANDLE, h as _);
    }
    std::mem::forget(f); // the handle stays open for the life of the process
}
