#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use meridian_core::secrets::cli as vault_cli;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--vault") {
        attach_windows_console_if_needed();
        return match run_vault_cli(&args[2..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("meridian --vault: {error}");
                ExitCode::FAILURE
            }
        };
    }

    meridian_lib::run();
    ExitCode::SUCCESS
}

#[cfg(target_os = "windows")]
fn attach_windows_console_if_needed() {
    // Release builds use `windows_subsystem = "windows"`, so stdout/stderr are
    // detached unless we re-attach to the caller's console.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(dw_process_id: u32) -> i32;
    }
    const ATTACH_PARENT_PROCESS: u32 = 0xFFFF_FFFF;
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

#[cfg(not(target_os = "windows"))]
fn attach_windows_console_if_needed() {}

fn run_vault_cli(args: &[String]) -> Result<(), String> {
    let Some(subcmd) = args.first().map(String::as_str) else {
        print_vault_usage();
        return Ok(());
    };
    if matches!(subcmd, "-h" | "--help" | "help") {
        print_vault_usage();
        return Ok(());
    }

    let mut data_dir: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;
    let mut recovery_key_file: Option<PathBuf> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--data-dir" | "-d" => {
                let value = args.get(i + 1).ok_or("missing value after --data-dir")?;
                data_dir = Some(PathBuf::from(value));
                i += 2;
            }
            "--out" | "-o" => {
                let value = args.get(i + 1).ok_or("missing value after --out")?;
                out_path = Some(PathBuf::from(value));
                i += 2;
            }
            "--recovery-key-file" => {
                let value = args.get(i + 1).ok_or("missing value after --recovery-key-file")?;
                recovery_key_file = Some(PathBuf::from(value));
                i += 2;
            }
            "-h" | "--help" => {
                print_vault_usage();
                return Ok(());
            }
            other => {
                return Err(format!("unknown option `{other}` (run `meridian --vault --help`)"));
            }
        }
    }

    match subcmd {
        "derive-key" => {
            let key = read_recovery_key(recovery_key_file)?;
            let derived = vault_cli::derive_key_from_recovery_key(&key)?;
            println!("DEK fingerprint : {}", derived.dek_fingerprint);
            println!(
                "SQLCipher PRAGMA: PRAGMA key = {};",
                derived.pragma_key_literal.as_str()
            );
            Ok(())
        }
        "verify" => {
            let dir = resolve_data_dir(data_dir)?;
            let key = read_recovery_key(recovery_key_file)?;
            let rt = build_runtime()?;
            let summary = rt.block_on(vault_cli::verify_data_dir(&dir, &key))?;
            println!("Data directory  : {}", dir.display());
            println!("DEK fingerprint : {}", summary.dek_fingerprint);
            println!("Database state  : {:?}", summary.db_state);
            if let Some(v) = summary.db_verify {
                println!("SQLCipher       : {}", v.cipher_version);
                println!("Integrity check : {}", if v.integrity_ok { "ok" } else { "FAILED" });
                println!("Tables          : {}", v.table_count);
            }
            println!(
                "local.vault     : {}",
                if !summary.local_vault_present {
                    "missing (meridian.db is still recoverable with Recovery Key alone)"
                } else if summary.local_vault_decrypted {
                    "present and verified"
                } else {
                    "present, but payload did not match this Recovery Key"
                }
            );
            Ok(())
        }
        "export" => {
            let out = out_path.ok_or("`export` requires --out <PATH>")?;
            let dir = resolve_data_dir(data_dir)?;
            let key = read_recovery_key(recovery_key_file)?;
            let rt = build_runtime()?;
            let report = rt.block_on(vault_cli::export_data_dir(&dir, &key, &out))?;
            println!("Exported plaintext SQLite database to {}", out.display());
            println!(
                "Verified {} tables ({} rows, {} bytes)",
                report.tables_verified, report.total_rows_verified, report.exported_bytes
            );
            Ok(())
        }
        "repair-slots" => {
            let dir = resolve_data_dir(data_dir)?;
            let key = read_recovery_key(recovery_key_file)?;
            let rt = build_runtime()?;
            let summary = rt.block_on(vault_cli::repair_primary_slot(&dir, &key))?;
            println!("Rebound primary OS keyring slot for {}", dir.display());
            println!("DEK fingerprint : {}", summary.dek_fingerprint);
            println!(
                "Database check  : {}",
                if summary.db_verified {
                    "verified encrypted meridian.db"
                } else {
                    "no encrypted meridian.db present"
                }
            );
            Ok(())
        }
        other => Err(format!(
            "unknown --vault subcommand `{other}` (expected derive-key | verify | export | repair-slots)"
        )),
    }
}

fn print_vault_usage() {
    println!(
        "Meridian pre-GUI vault recovery CLI (#57)\n\n\
         Usage:\n  \
           meridian --vault derive-key [--recovery-key-file <PATH>]\n  \
           meridian --vault verify [--data-dir <DIR>] [--recovery-key-file <PATH>]\n  \
           meridian --vault export --out <FILE> [--data-dir <DIR>] [--recovery-key-file <PATH>]\n  \
           meridian --vault repair-slots [--data-dir <DIR>] [--recovery-key-file <PATH>]"
    );
}

fn build_runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("failed to start async runtime: {e}"))
}

fn resolve_data_dir(explicit: Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(dir) = explicit {
        return Ok(dir);
    }
    vault_cli::default_desktop_data_dir()
        .ok_or_else(|| "could not resolve platform data directory; pass --data-dir".to_string())
}

fn read_recovery_key(file: Option<PathBuf>) -> Result<String, String> {
    if let Some(path) = file {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("failed to read recovery key file {}: {e}", path.display()))?;
        return Ok(raw.trim().to_owned());
    }
    eprint!("Enter Meridian Recovery Key (MRK1-...): ");
    let _ = io::stderr().flush();
    let mut line = String::new();
    io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| format!("failed to read recovery key from stdin: {e}"))?;
    let trimmed = line.trim().to_owned();
    if trimmed.is_empty() {
        return Err("recovery key input was empty".into());
    }
    Ok(trimmed)
}
