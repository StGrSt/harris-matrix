//! WebAssembly-Ausgang ohne wasm-bindgen: vier rohe Exporte, das Gegenstück
//! ist `web/src/rules/wasmBackend.ts`.
//!
//!   hma_alloc(len) -> ptr          Platz für die Eingabe (UTF-8)
//!   hma_free(ptr, len)
//!   hma_call(op, ptr, len) -> 0|1  0 = Ergebnis-JSON, 1 = Fehlertext
//!   hma_out_ptr() / hma_out_len()  Ausgabe des letzten Aufrufs (UTF-8)
//!
//! WebAssembly läuft hier in EINEM Thread; die Ausgabe des letzten Aufrufs
//! bleibt bis zum nächsten stehen.

use std::cell::RefCell;

thread_local! {
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn hma_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr`/`len` müssen aus `hma_alloc(len)` stammen und dürfen nur einmal
/// freigegeben werden.
#[no_mangle]
pub unsafe extern "C" fn hma_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// # Safety
/// `ptr`/`len` müssen einen gültigen, initialisierten Speicherbereich
/// bezeichnen (die Eingabe, vom Aufrufer nach `hma_alloc` geschrieben).
#[no_mangle]
pub unsafe extern "C" fn hma_call(op: u32, ptr: *const u8, len: usize) -> u32 {
    let bytes = std::slice::from_raw_parts(ptr, len);
    let (status, text) = match std::str::from_utf8(bytes) {
        Err(e) => (1, format!("Eingabe ist kein UTF-8: {e}")),
        Ok(input) => match crate::call(op, input) {
            Ok(s) => (0, s),
            Err(s) => (1, s),
        },
    };
    OUT.with(|o| *o.borrow_mut() = text.into_bytes());
    status
}

#[no_mangle]
pub extern "C" fn hma_out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn hma_out_len() -> usize {
    OUT.with(|o| o.borrow().len())
}
