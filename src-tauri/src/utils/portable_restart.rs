//! One-shot handoff between the two portable processes. No persistent launch flag.
const ARG: &str = "--clash3d-tun=";

fn parse_handoff(arg: &str) -> Option<(u32, &str)> {
    let (pid, nonce) = arg.strip_prefix(ARG)?.split_once(':')?;
    let pid = pid.parse::<u32>().ok()?;
    (pid != 0 && nonce.len() == 32 && nonce.bytes().all(|b| b.is_ascii_hexdigit())).then_some((pid, nonce))
}

#[cfg(windows)]
pub(crate) use windows::{launch, receive};

#[cfg(windows)]
mod windows {
    use super::{ARG, parse_handoff};
    use anyhow::{Context as _, Result, bail, ensure};
    use deelevate::{PrivilegeLevel, Token};
    use std::{
        ffi::OsStr,
        io,
        mem::size_of,
        os::windows::{
            ffi::OsStrExt as _,
            io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle},
        },
        ptr::null,
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, ERROR_CANCELLED, GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{
            CreateEventW, EVENT_MODIFY_STATE, OpenEventW, OpenProcess, PROCESS_SYNCHRONIZE,
            SYNCHRONIZATION_SYNCHRONIZE, SetEvent, WaitForMultipleObjects, WaitForSingleObject,
        },
        UI::Shell::{SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW},
    };

    fn wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain([0]).collect()
    }

    fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        // All callers transfer a fresh non-null kernel handle to this owner.
        Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
    }

    fn event(nonce: &str, role: &str, access: Option<u32>) -> Result<OwnedHandle> {
        let name = wide(OsStr::new(&format!(r"Local\Clash3D-Tun-{nonce}-{role}")));
        // The UTF-16 buffer lives throughout each call. No handles are inheritable.
        if let Some(access) = access {
            return Ok(owned(unsafe { OpenEventW(access, 0, name.as_ptr()) })?);
        }
        let handle = owned(unsafe { CreateEventW(null(), 1, 0, name.as_ptr()) })?;
        ensure!(
            unsafe { GetLastError() } != ERROR_ALREADY_EXISTS,
            "Duplicate TUN request"
        );
        Ok(handle)
    }

    fn signal(handle: &OwnedHandle) -> io::Result<()> {
        if unsafe { SetEvent(handle.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn wait_first(first: &OwnedHandle, second: &OwnedHandle, timeout: u32) -> bool {
        let handles = [first.as_raw_handle(), second.as_raw_handle()];
        // Both objects remain open until the wait completes.
        unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, timeout) == WAIT_OBJECT_0 }
    }

    pub(crate) struct Handoff {
        child: OwnedHandle,
        commit: OwnedHandle,
        abort: OwnedHandle,
    }

    impl Handoff {
        pub(crate) fn cancel(self) {
            let _ = signal(&self.abort);
        }

        pub(crate) fn commit(self) -> Result<()> {
            ensure!(
                unsafe { WaitForSingleObject(self.child.as_raw_handle(), 0) } == WAIT_TIMEOUT,
                "Replacement process exited"
            );
            Ok(signal(&self.commit)?)
        }
    }

    // Only the running executable can be relaunched. Neither path nor arguments come from IPC.
    pub(crate) fn launch() -> Result<Option<Handoff>> {
        let exe = std::env::current_exe()?;
        let file = wide(exe.as_os_str());
        let directory = wide(exe.parent().context("Missing application directory")?.as_os_str());
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes)?;
        let nonce = format!("{:032x}", u128::from_le_bytes(bytes));
        let ready = event(&nonce, "ready", None)?;
        let abort = event(&nonce, "abort", None)?;
        let commit = event(&nonce, "commit", None)?;
        let params = wide(OsStr::new(&format!("{ARG}{}:{nonce}", std::process::id())));
        let mut info = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            lpVerb: windows_sys::w!("runas"),
            lpFile: file.as_ptr(),
            lpParameters: params.as_ptr(),
            lpDirectory: directory.as_ptr(),
            nShow: 1,
            ..Default::default()
        };
        // ShellExecuteExW requests normal Windows consent synchronously on a blocking thread.
        if unsafe { ShellExecuteExW(&mut info) } == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
                return Ok(None);
            }
            return Err(error.into());
        }
        let child = owned(info.hProcess)?;
        if !wait_first(&ready, &child, 30_000) {
            let _ = signal(&abort);
            bail!("Administrator restart did not become ready");
        }
        Ok(Some(Handoff { child, commit, abort }))
    }

    /// None exits the waiting child without touching the original instance.
    pub(crate) fn receive() -> Result<Option<bool>> {
        let mut args = std::env::args_os().skip(1);
        let Some(arg) = args.next() else { return Ok(Some(false)) };
        let Some((parent_id, nonce)) = arg.to_str().and_then(parse_handoff) else {
            return Ok(Some(false));
        };
        ensure!(args.next().is_none(), "Unexpected restart arguments");
        // Tauri may replay the original arguments on a later ordinary restart.
        // A consumed request has no live event and cannot turn TUN on again.
        let Ok(ready) = event(nonce, "ready", Some(EVENT_MODIFY_STATE)) else {
            return Ok(Some(false));
        };
        let token = Token::with_current_process()?;
        ensure!(
            token.privilege_level()? != PrivilegeLevel::NotPrivileged,
            "Administrator rights required"
        );
        let abort = event(nonce, "abort", Some(SYNCHRONIZATION_SYNCHRONIZE))?;
        let commit = event(nonce, "commit", Some(SYNCHRONIZATION_SYNCHRONIZE))?;
        let parent = owned(unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, parent_id) })?;
        signal(&ready)?;
        // A parent crash or a failed stop must never authorize a TUN change.
        if !wait_first(&commit, &abort, 90_000) {
            return Ok(None);
        }
        ensure!(
            unsafe { WaitForSingleObject(parent.as_raw_handle(), 30_000) } == WAIT_OBJECT_0,
            "Timed out waiting for Clash 3D to exit"
        );
        Ok(Some(true))
    }
}

#[cfg(test)]
mod tests {
    use super::{ARG, parse_handoff};
    #[test]
    fn only_accepts_a_single_tun_handoff() {
        let key = "0123456789abcdef0123456789abcdef";
        assert_eq!(parse_handoff(&format!("{ARG}47:{key}")), Some((47, key)));
        for invalid in [
            format!("{ARG}0:{key}"),
            format!("{ARG}47:{key} cmd"),
            format!("{ARG}47:abc"),
            format!("{ARG}47:/{}", &key[1..]),
            format!("clash-3d://{ARG}47:{key}"),
        ] {
            assert_eq!(parse_handoff(&invalid), None);
        }
    }
}
