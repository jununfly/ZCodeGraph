use std::env;
use std::io::{self, Read};
use std::path::Path;
use std::process;

use zcodegraph_core::{
    candidate_producer_json, error_json, match_name_json, progress_json, result_json, run_index,
    start_heap_profiler, IndexRequest,
};

fn monitor_parent_stdin() {
    std::thread::spawn(|| {
        let mut byte = [0_u8; 1];
        loop {
            match io::stdin().read(&mut byte) {
                Ok(0) | Err(_) => process::exit(4),
                Ok(_) => {}
            }
        }
    });
}

#[cfg(target_os = "linux")]
fn arm_parent_death_signal() {
    // PR_SET_PDEATHSIG is Linux-specific. The process group and channel EOF
    // provide the common supervision boundary on every supported Unix.
    unsafe {
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
    }
    if unsafe { libc::getppid() } == 1 {
        process::exit(4);
    }
}

#[cfg(not(target_os = "linux"))]
fn arm_parent_death_signal() {}

fn run_supervised_index(args: Vec<String>) {
    let borrowed_index_lease = args
        .iter()
        .any(|arg| arg == "--index-write-lease-externally-held");
    if borrowed_index_lease {
        require_active_outer_index_lease(&args);
    }
    let forwarded: Vec<String> = args
        .iter()
        .filter(|arg| arg.as_str() != "--index-write-lease-externally-held")
        .cloned()
        .collect();
    run_supervised_writer(forwarded, borrowed_index_lease);
}

fn require_active_outer_index_lease(args: &[String]) {
    let project = args
        .windows(2)
        .find(|pair| pair[0] == "--project-path")
        .map(|pair| Path::new(&pair[1]));
    let externally_held = project.is_some_and(|project| {
        zcodegraph_core::IndexWriteLease::diagnose(project)
            == zcodegraph_core::RendezvousState::ActiveWriter
    });
    if !externally_held {
        eprintln!("an externally held index-write lease requires an active outer OS writer");
        process::exit(2);
    }
}

fn run_supervised_writer(args: Vec<String>, borrowed_index_lease: bool) {
    let executable = env::current_exe().unwrap_or_else(|error| {
        eprintln!("cannot locate native index worker: {}", error);
        process::exit(2);
    });
    let mut forwarded = Vec::with_capacity(args.len() + 2);
    if borrowed_index_lease {
        // This private argv selector is created only after the supervisor's
        // active-OS-writer check. A public `index` flag never enables it.
        forwarded.push("internal-supervised-borrowed-index".to_string());
    }
    if !args
        .iter()
        .any(|arg| arg == "--replacement-gate-externally-held")
    {
        forwarded.push("--replacement-gate-externally-held".to_string());
    }
    forwarded.extend(args);
    let mut command = process::Command::new(executable);
    command.args(forwarded);
    let mut child = zcodegraph_core::process_supervision::spawn_supervised(&mut command)
        .unwrap_or_else(|error| {
            eprintln!("native index process supervision unavailable: {}", error);
            process::exit(2);
        });
    #[cfg(feature = "test-fault-injection")]
    if let Ok(path) = env::var("ZCG_TEST_SUPERVISED_WRITER_PID_PATH") {
        if let Err(error) = std::fs::write(path, child.id().to_string()) {
            eprintln!("cannot record supervised writer PID: {}", error);
            process::exit(2);
        }
    }
    match zcodegraph_core::process_supervision::wait_for_supervision(&mut child) {
        Ok(status) => process::exit(status.code().unwrap_or(1)),
        Err(error) if error.kind() == io::ErrorKind::Interrupted => process::exit(4),
        Err(error) => {
            eprintln!("native index process supervision failed: {}", error);
            process::exit(2);
        }
    }
}

/// ADR-0011 §1/§3: one supervised native process owns the sole OS lock handle
/// for `.zcodegraph/zcodegraph.lock`. Node borrows this lease through the
/// helper's stdin supervision channel; EOF (normal release, parent exit, or
/// SIGKILL closing the pipe) releases the OS lock through handle cleanup.
/// No PID files, no unlink, no stale-by-age reclamation.
fn run_index_write_lease(args: &[String]) {
    let mut project_path: Option<String> = None;
    let mut diagnose_only = false;
    let mut diagnose_json = false;
    let mut repair_only = false;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--project-path" => {
                index += 1;
                project_path = args.get(index).cloned();
            }
            "--diagnose" => diagnose_only = true,
            "--diagnose-json" => diagnose_json = true,
            "--repair" => repair_only = true,
            other => {
                eprintln!("unknown index-lease argument: {}", other);
                process::exit(2);
            }
        }
        index += 1;
    }
    let Some(project_path) = project_path else {
        eprintln!("--project-path is required");
        process::exit(2);
    };
    let project = Path::new(&project_path);

    if diagnose_only || diagnose_json {
        // Inspection only: never deletes the rendezvous file and never reports
        // not-locked while another process holds the OS lock (ADR-0011 §4).
        // `--diagnose` keeps its single-token output for `unlock` compatibility;
        // `--diagnose-json` adds the independent channel's non-sensitive owner.
        let details = zcodegraph_core::IndexWriteLease::diagnose_with_owner(project);
        if diagnose_json {
            let owner = match details.owner {
                Some(owner) => format!(
                    "{{\"pid\":{},\"acquiredAt\":{}}}",
                    owner.pid, owner.acquired_at_ms
                ),
                None => "null".to_string(),
            };
            println!(
                "{{\"state\":\"{}\",\"owner\":{}}}",
                details.state.as_str(),
                owner
            );
        } else {
            println!("{}", details.state.as_str());
        }
        return;
    }

    arm_parent_death_signal();
    let lease = match zcodegraph_core::IndexWriteLease::acquire(project) {
        Ok(lease) => lease,
        Err(error) => {
            eprintln!("{}", error);
            process::exit(match error.kind() {
                io::ErrorKind::WouldBlock => 3,
                io::ErrorKind::PermissionDenied => 5,
                io::ErrorKind::Unsupported => 5,
                _ => 2,
            });
        }
    };

    if repair_only {
        // `acquire` already rewrote bounded metadata in place through the
        // locked handle. Force is metadata repair, not a lock bypass: an
        // active writer makes acquire fail with WouldBlock above.
        if let Err(error) = lease.release() {
            eprintln!("index-write lease unlock failed: {}", error);
            process::exit(4);
        }
        println!("repaired");
        return;
    }

    println!("acquired");
    {
        use std::io::Write;
        let _ = io::stdout().flush();
    }
    // Hold the lease until the supervision channel closes. A parent SIGKILL
    // closes the pipe through the OS, so no delete-to-recover is needed.
    let mut byte = [0_u8; 1];
    loop {
        match io::stdin().read(&mut byte) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
    }
    if let Err(error) = lease.release() {
        // Unlock errors must be surfaced, never converted into an unlink.
        eprintln!("index-write lease unlock failed: {}", error);
        process::exit(4);
    }
    #[cfg(feature = "test-fault-injection")]
    if env::var_os("ZCG_TEST_INDEX_LEASE_EXIT_CODE").is_some_and(|value| value == "4") {
        // Exercise the TypeScript release channel with a real native helper.
        process::exit(4);
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("index-lease") {
        run_index_write_lease(&args[1..]);
        return;
    }
    if args.first().map(String::as_str) == Some("supervised-index") {
        run_supervised_index(args[1..].to_vec());
        return;
    }
    if matches!(
        args.first().map(String::as_str),
        Some("worker-lease" | "replacement-gate")
    ) {
        monitor_parent_stdin();
    }
    if matches!(
        args.first().map(String::as_str),
        Some("worker-lease" | "replacement-gate")
    ) {
        run_replacement_gate_command(&args);
        return;
    }
    if args.first().map(String::as_str) == Some("match-name") {
        let mut input = String::new();
        if let Err(err) = io::stdin().read_to_string(&mut input) {
            eprintln!("{}", error_json(&format!("failed to read stdin: {}", err)));
            process::exit(2);
        }
        match match_name_json(&input) {
            Ok(output) => println!("{}", output),
            Err(message) => {
                eprintln!("{}", error_json(&message));
                process::exit(2);
            }
        }
        return;
    }
    if args.first().map(String::as_str) == Some("produce-candidates") {
        let mut input = String::new();
        if let Err(err) = io::stdin().read_to_string(&mut input) {
            eprintln!("{}", error_json(&format!("failed to read stdin: {}", err)));
            process::exit(2);
        }
        match candidate_producer_json(&input) {
            Ok(output) => println!("{}", output),
            Err(message) => {
                eprintln!("{}", error_json(&message));
                process::exit(2);
            }
        }
        return;
    }

    let internal_borrowed_index =
        args.first().map(String::as_str) == Some("internal-supervised-borrowed-index");
    if internal_borrowed_index {
        require_active_outer_index_lease(&args[1..]);
    }
    let borrowed_replacement_gate = args
        .iter()
        .any(|arg| arg == "--replacement-gate-externally-held");
    let borrowed_index_lease_flag = args
        .iter()
        .any(|arg| arg == "--index-write-lease-externally-held");
    if borrowed_index_lease_flag {
        eprintln!(
            "{}",
            error_json(
                "an externally held index-write lease is available only through supervised-index"
            )
        );
        process::exit(2);
    }
    if internal_borrowed_index && !borrowed_replacement_gate {
        eprintln!(
            "{}",
            error_json("a borrowed index-write lease requires an externally held replacement gate")
        );
        process::exit(2);
    }
    if borrowed_replacement_gate {
        arm_parent_death_signal();
        monitor_parent_stdin();
    }
    let worker_args = if internal_borrowed_index {
        args[1..].to_vec()
    } else {
        args
    };
    match parse_args(worker_args, borrowed_replacement_gate) {
        Ok(request) => {
            let _heap_profiler = match start_heap_profiler(&request.project_path) {
                Ok(profiler) => profiler,
                Err(message) => {
                    eprintln!("{}", error_json(&message));
                    process::exit(2);
                }
            };
            println!("{}", progress_json("scanning", 0, 1));
            let result = if internal_borrowed_index {
                zcodegraph_core::run_index_with_borrowed_gate_and_index_lease(&request)
            } else if borrowed_replacement_gate {
                zcodegraph_core::run_index_with_borrowed_gate(&request)
            } else {
                run_index(&request)
            };
            let success = result.success;
            println!("{}", result_json(&result));
            if !success {
                process::exit(1);
            }
        }
        Err(message) => {
            eprintln!("{}", error_json(&message));
            process::exit(2);
        }
    }
}

fn run_replacement_gate_command(args: &[String]) {
    let command = args[0].as_str();
    let mut project_path: Option<String> = None;
    let mut wait_ms = 5_000;
    let mut index = 1;
    while index < args.len() {
        match args[index].as_str() {
            "--project-path" => {
                index += 1;
                project_path = args.get(index).cloned();
            }
            "--wait-ms" => {
                index += 1;
                wait_ms = match args.get(index).and_then(|value| value.parse::<u64>().ok()) {
                    Some(value) => value,
                    None => {
                        eprintln!("invalid --wait-ms");
                        process::exit(2);
                    }
                };
            }
            other => {
                eprintln!("unknown replacement gate argument: {}", other);
                process::exit(2);
            }
        }
        index += 1;
    }
    let Some(project_path) = project_path else {
        eprintln!("--project-path is required");
        process::exit(2);
    };
    let acquired = if command == "worker-lease" {
        zcodegraph_core::acquire_worker_lease(Path::new(&project_path), wait_ms)
            .map(|lease| (None, lease))
    } else {
        zcodegraph_core::acquire_replacement_gate(Path::new(&project_path), wait_ms)
            .map(|(intent, lease)| (Some(intent), lease))
    };
    let _lease = match acquired {
        Ok(lease) => lease,
        Err(error) => {
            eprintln!("{}", error);
            process::exit(if error.kind() == io::ErrorKind::WouldBlock {
                3
            } else {
                2
            });
        }
    };
    println!("acquired");
    // Both helpers keep their lease until terminated. Exclusive replacement
    // probes also release by process exit, after reporting acquisition.
    let _lease = _lease;
    loop {
        std::thread::park();
    }
}

fn parse_args(args: Vec<String>, borrowed_replacement_gate: bool) -> Result<IndexRequest, String> {
    IndexRequest::from_index_args(args, borrowed_replacement_gate)
}
