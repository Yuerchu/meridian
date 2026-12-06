// node --test --test-isolation=none scripts/check-windows-no-window.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'

import { canCompileOnWindows, loadProcessSources, noWindowProblems } from './check-windows-no-window.mjs'

const CORE = 'src-tauri/crates/core/src'
const SANDBOX_WIN = 'src-tauri/crates/sandbox-windows/src'
const SHELL = 'src-tauri/src'

function problemsFor(files) {
  const read = (p) => files[p] ?? null
  const list = (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`))
  return noWindowProblems(loadProcessSources(read, list))
}

test('canCompileOnWindows evaluates Rust cfg expressions accurately', () => {
  assert.equal(canCompileOnWindows('windows'), true)
  assert.equal(canCompileOnWindows('target_os = "windows"'), true)
  assert.equal(canCompileOnWindows('not(target_os = "android")'), true)
  assert.equal(canCompileOnWindows('any(target_os = "linux", target_os = "windows")'), true)

  assert.equal(canCompileOnWindows('unix'), false)
  assert.equal(canCompileOnWindows('target_os = "linux"'), false)
  assert.equal(canCompileOnWindows('target_os = "macos"'), false)
  assert.equal(canCompileOnWindows('not(windows)'), false)
  assert.equal(canCompileOnWindows('not(target_os = "windows")'), false)
  assert.equal(canCompileOnWindows('any(target_os = "linux", target_os = "macos")'), false)
  assert.equal(canCompileOnWindows('not(any(target_os = "linux", target_os = "macos", target_os = "windows"))'), false)
  assert.equal(canCompileOnWindows('all(feature = "x", unix)'), false)

  assert.equal(canCompileOnWindows('feature = "x"'), null)
  assert.equal(canCompileOnWindows('all(feature = "x", not(target_os = "android"))'), null)
})

test('Command::new without CREATE_NO_WINDOW is refused in core and shell production code', () => {
  const problems = problemsFor({
    [`${CORE}/container.rs`]: `
      async fn docker(&self) {
          let _ = tokio::process::Command::new("docker").output().await;
      }`,
    [`${SHELL}/commands/util.rs`]: `
      fn launch() {
          let _ = std::process::Command::new("pwsh").spawn();
      }`,
  })
  assert.equal(problems.length, 2)
  assert.match(problems[0], /util\.rs:3/)
  assert.match(problems[1], /container\.rs:3/)
})

test('Command::new with creation_flags(0x08000000) or CREATE_NO_WINDOW passes', () => {
  const problems = problemsFor({
    [`${CORE}/container.rs`]: `
      async fn docker(&self) {
          let mut cmd = Command::new("docker");
          #[cfg(windows)]
          cmd.creation_flags(0x08000000);
          let _ = cmd.output().await;
      }`,
    [`${SHELL}/ime/host.rs`]: `
      const CREATE_NO_WINDOW: u32 = 0x0800_0000;
      fn start() {
          std::process::Command::new("host")
              .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
              .spawn();
      }`,
  })
  assert.deepEqual(problems, [])
})

test('Command::new with unrelated creation_flags is still refused', () => {
  const problems = problemsFor({
    [`${CORE}/x.rs`]: `
      fn spawn() {
          let mut cmd = std::process::Command::new("cmd");
          cmd.creation_flags(DETACHED_PROCESS);
      }`,
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /x\.rs:3/)
})

test('CreateProcessAsUserW requires CREATE_NO_WINDOW', () => {
  const missing = problemsFor({
    [`${SANDBOX_WIN}/process.rs`]: `
      pub unsafe fn create_process_as_user() {
          let creation_flags = CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
          CreateProcessAsUserW(h, null(), cmd, null_mut(), null_mut(), 1, creation_flags, env, cwd, &si, &mut pi);
      }`,
  })
  assert.equal(missing.length, 1)
  assert.match(missing[0], /process\.rs:4/)

  const fixed = problemsFor({
    [`${SANDBOX_WIN}/process.rs`]: `
      pub unsafe fn create_process_as_user() {
          let creation_flags = CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW;
          CreateProcessAsUserW(h, null(), cmd, null_mut(), null_mut(), 1, creation_flags, env, cwd, &si, &mut pi);
      }`,
  })
  assert.deepEqual(fixed, [])
})

test('non-Windows cfg modules and statements are skipped while Windows branch is still checked', () => {
  const problems = problemsFor({
    [`${CORE}/sleep/mod.rs`]: `
      #[cfg(target_os = "linux")]
      mod linux;
    `,
    [`${CORE}/sleep/linux.rs`]: `
      fn spawn() { let _ = Command::new("systemd-inhibit").spawn(); }
    `,
    [`${CORE}/board_collab.rs`]: `
      async fn alert() {
          #[cfg(target_os = "windows")]
          let mut cmd = {
              let mut c = tokio::process::Command::new("cmd");
              c.creation_flags(0x08000000);
              c
          };
          #[cfg(not(target_os = "windows"))]
          let mut cmd = {
              let mut c = tokio::process::Command::new("lark-cli");
              c
          };
      }
    `,
  })
  assert.deepEqual(problems, [])
})

test('tests, comments, strings, and explicit windows-console-allowed opt-outs are allowed', () => {
  const problems = problemsFor({
    [`${CORE}/x.rs`]: `
      // Command::new("not-code")
      fn f() {
          let _s = "Command::new(\\"x\\") CreateProcessAsUserW()";
      }
      fn interactive() {
          // windows-console-allowed: user explicitly asked to open a terminal
          let _ = std::process::Command::new("wt.exe").spawn();
      }
      #[cfg(test)]
      mod tests {
          fn helper() { let _ = std::process::Command::new("git").output(); }
      }
    `,
    [`${CORE}/mod.rs`]: '#[cfg(test)]\nmod test_helper;',
    [`${CORE}/test_helper.rs`]: 'fn h() { let _ = std::process::Command::new("cmd").output(); }',
  })
  assert.deepEqual(problems, [])
})
