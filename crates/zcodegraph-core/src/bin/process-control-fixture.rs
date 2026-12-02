//! Test-only whole-process suspension control for real index-lease holders.
//!
//! This binary is not a production lock adapter. Unix uses SIGSTOP/SIGCONT.
//! Windows uses the ntdll whole-process operation and independently checks
//! every thread's actual suspend count. The receipt binds resume to the same
//! process creation time, preventing a recycled PID from being resumed.

use std::env;
use std::io;
use std::process;

#[cfg(unix)]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SuspensionReceipt {
    action: String,
    pid: u32,
}

#[cfg(unix)]
fn control(pid: u32, resume: bool) -> io::Result<SuspensionReceipt> {
    let signal = if resume { libc::SIGCONT } else { libc::SIGSTOP };
    if unsafe { libc::kill(pid as i32, signal) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(SuspensionReceipt {
        action: if resume { "resume" } else { "suspend" }.to_owned(),
        pid,
    })
}

#[cfg(windows)]
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SuspensionReceipt {
    action: String,
    pid: u32,
    process_created_at: u64,
    thread_ids: Vec<u32>,
}

#[cfg(windows)]
struct OwnedHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl OwnedHandle {
    fn new(handle: windows_sys::Win32::Foundation::HANDLE, operation: &str) -> io::Result<Self> {
        if handle.is_null() {
            Err(io::Error::new(
                io::Error::last_os_error().kind(),
                format!("{operation}: {}", io::Error::last_os_error()),
            ))
        } else {
            Ok(Self(handle))
        }
    }
}

#[cfg(windows)]
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}

#[cfg(windows)]
extern "system" {
    fn NtSuspendProcess(process: windows_sys::Win32::Foundation::HANDLE) -> i32;
    fn NtResumeProcess(process: windows_sys::Win32::Foundation::HANDLE) -> i32;
}

#[cfg(windows)]
fn process_handle(pid: u32) -> io::Result<OwnedHandle> {
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SUSPEND_RESUME,
    };
    OwnedHandle::new(
        unsafe {
            OpenProcess(
                PROCESS_SUSPEND_RESUME | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        },
        "OpenProcess(PROCESS_SUSPEND_RESUME | PROCESS_QUERY_LIMITED_INFORMATION)",
    )
    .map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("OpenProcess(PROCESS_SUSPEND_RESUME, {pid}) failed: {error}"),
        )
    })
}

#[cfg(windows)]
fn process_created_at(process: &OwnedHandle) -> io::Result<u64> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetProcessTimes;
    let mut created = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut unused = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    if unsafe {
        GetProcessTimes(
            process.0,
            &mut created,
            &mut unused,
            &mut unused,
            &mut unused,
        )
    } == 0
    {
        return Err(io::Error::new(
            io::Error::last_os_error().kind(),
            format!("GetProcessTimes: {}", io::Error::last_os_error()),
        ));
    }
    Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

#[cfg(windows)]
fn open_thread(id: u32) -> io::Result<OwnedHandle> {
    use windows_sys::Win32::System::Threading::{
        OpenThread, THREAD_QUERY_INFORMATION, THREAD_SUSPEND_RESUME,
    };
    OwnedHandle::new(
        unsafe { OpenThread(THREAD_QUERY_INFORMATION | THREAD_SUSPEND_RESUME, 0, id) },
        "OpenThread(THREAD_QUERY_INFORMATION | THREAD_SUSPEND_RESUME)",
    )
    .map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("OpenThread(THREAD_QUERY_INFORMATION, {id}) failed: {error}"),
        )
    })
}

#[cfg(windows)]
fn thread_suspend_count(thread: &OwnedHandle) -> io::Result<u32> {
    use windows_sys::Wdk::System::Threading::{NtQueryInformationThread, ThreadSuspendCount};
    let mut count = 0_u32;
    let status = unsafe {
        NtQueryInformationThread(
            thread.0,
            ThreadSuspendCount,
            (&mut count as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
            std::ptr::null_mut(),
        )
    };
    if status < 0 {
        Err(io::Error::other(format!(
            "NtQueryInformationThread(ThreadSuspendCount) failed: {status:#x}"
        )))
    } else {
        Ok(count)
    }
}

#[cfg(windows)]
fn thread_counts(pid: u32) -> io::Result<Vec<(u32, u32)>> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = OwnedHandle(snapshot);
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
    if unsafe { Thread32First(snapshot.0, &mut entry) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut counts = Vec::new();
    loop {
        if entry.th32OwnerProcessID == pid {
            let thread = open_thread(entry.th32ThreadID)?;
            counts.push((entry.th32ThreadID, thread_suspend_count(&thread)?));
        }
        if unsafe { Thread32Next(snapshot.0, &mut entry) } == 0 {
            break;
        }
    }
    if counts.is_empty() {
        return Err(io::Error::other(
            "index-lease holder has no inspectable thread",
        ));
    }
    Ok(counts)
}

#[cfg(windows)]
fn require_counts(counts: &[(u32, u32)], expected: u32) -> io::Result<()> {
    for (id, actual) in counts {
        if *actual != expected {
            return Err(io::Error::other(format!(
                "holder thread {id} has suspend count {actual}, expected {expected}"
            )));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn suspend(pid: u32) -> io::Result<SuspensionReceipt> {
    let process = process_handle(pid)?;
    let process_created_at = process_created_at(&process)?;
    // This fixture owns suspension for the test. Never overwrite an unknown
    // external suspension count or mistake one for this operation.
    require_counts(&thread_counts(pid)?, 0)?;
    let status = unsafe { NtSuspendProcess(process.0) };
    if status < 0 {
        return Err(io::Error::other(format!(
            "NtSuspendProcess failed for {pid}: {status:#x}"
        )));
    }
    let result = (|| {
        let counts = thread_counts(pid)?;
        require_counts(&counts, 1)?;
        Ok(SuspensionReceipt {
            action: "suspend".to_owned(),
            pid,
            process_created_at,
            thread_ids: counts.into_iter().map(|(id, _)| id).collect(),
        })
    })();
    if result.is_err() {
        let rollback = unsafe { NtResumeProcess(process.0) };
        if rollback < 0 {
            return Err(io::Error::other(format!(
                "suspension validation failed for {pid}; rollback NtResumeProcess also failed: {rollback:#x}"
            )));
        }
    }
    result
}

#[cfg(windows)]
fn resume(receipt: SuspensionReceipt) -> io::Result<SuspensionReceipt> {
    let process = process_handle(receipt.pid)?;
    if process_created_at(&process)? != receipt.process_created_at {
        return Err(io::Error::other(
            "process creation time no longer matches the suspension receipt",
        ));
    }
    let counts = thread_counts(receipt.pid)?;
    require_counts(&counts, 1).map_err(|error| {
        io::Error::other(format!(
            "{error}; suspend receipt thread IDs={:?}, observed counts={counts:?}",
            receipt.thread_ids
        ))
    })?;
    let status = unsafe { NtResumeProcess(process.0) };
    if status < 0 {
        return Err(io::Error::other(format!(
            "NtResumeProcess failed for {}: {status:#x}",
            receipt.pid
        )));
    }
    let counts = thread_counts(receipt.pid)?;
    if let Err(error) = require_counts(&counts, 0) {
        let rollback = unsafe { NtSuspendProcess(process.0) };
        if rollback < 0 {
            return Err(io::Error::other(format!(
                "resume validation failed: {error}; rollback NtSuspendProcess also failed: {rollback:#x}"
            )));
        }
        return Err(error);
    }
    Ok(SuspensionReceipt {
        action: "resume".to_owned(),
        ..receipt
    })
}

#[cfg(windows)]
fn control(pid: u32, should_resume: bool, receipt_path: &str) -> io::Result<SuspensionReceipt> {
    if !should_resume {
        return suspend(pid);
    }
    let bytes = std::fs::read(receipt_path)?;
    let receipt: SuspensionReceipt = serde_json::from_slice(&bytes)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if receipt.action != "suspend" || receipt.pid != pid {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "resume receipt does not match the requested process",
        ));
    }
    resume(receipt)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() != 3 || !matches!(args[0].as_str(), "suspend" | "resume" | "inspect") {
        eprintln!("process-control-fixture requires suspend|resume|inspect <pid> <receipt-path>");
        process::exit(2);
    }
    let pid = args[1].parse::<u32>().unwrap_or_else(|_| {
        eprintln!("process-control-fixture requires a numeric PID");
        process::exit(2);
    });
    if args[0] == "inspect" {
        #[cfg(windows)]
        match thread_counts(pid) {
            Ok(counts) => {
                println!("{}", serde_json::json!({ "pid": pid, "threads": counts }));
                return;
            }
            Err(error) => {
                eprintln!("process-control-fixture inspection failed: {error}");
                process::exit(1);
            }
        }
        #[cfg(not(windows))]
        {
            eprintln!("process-control-fixture inspect is available only on Windows");
            process::exit(2);
        }
    }
    #[cfg(windows)]
    let receipt = match control(pid, args[0] == "resume", &args[2]) {
        Ok(receipt) => receipt,
        Err(error) => {
            eprintln!("process-control-fixture failed: {error}");
            process::exit(1);
        }
    };
    #[cfg(unix)]
    let receipt = match control(pid, args[0] == "resume") {
        Ok(receipt) => receipt,
        Err(error) => {
            eprintln!("process-control-fixture failed: {error}");
            process::exit(1);
        }
    };
    let json = serde_json::to_string(&receipt).unwrap_or_else(|error| {
        eprintln!("process-control-fixture cannot encode acknowledgement: {error}");
        process::exit(1);
    });
    if args[0] == "suspend" {
        if let Err(error) = std::fs::write(&args[2], format!("{json}\n")) {
            eprintln!("process-control-fixture cannot write acknowledgement: {error}");
            #[cfg(windows)]
            if let Ok(process) = process_handle(pid) {
                let rollback = unsafe { NtResumeProcess(process.0) };
                if rollback < 0 {
                    eprintln!(
                        "process-control-fixture acknowledgement rollback failed: {rollback:#x}"
                    );
                }
            }
            process::exit(1);
        }
    }
    println!("{json}");
}
