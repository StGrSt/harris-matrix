//! WebAssembly-Ausgang ohne wasm-bindgen (Ziel `wasm32-wasip1`); Gegenstück:
//! `web/src/engine/engineWasm.ts`.
//!
//!   hma_alloc(len) -> ptr          Platz für die Eingabe (UTF-8)
//!   hma_free(ptr, len)
//!   hma_call(op, ptr, len) -> 0|1  0 = Ergebnis-JSON, 1 = Fehlertext
//!   hma_out_ptr() / hma_out_len()  Ausgabe des letzten Aufrufs (UTF-8)
//!   hma_out_clear()                Ausgabe freigeben (große Ergebnisse)
//!
//! Import `env.hma_progress(ptr, len)`: jede Fortschrittsmeldung der Engine,
//! synchron während `hma_call`.
//!
//! WARUM `wasm32-wasip1` und nicht `wasm32-unknown-unknown`: die Engine misst
//! Zeiten mit `std::time::Instant`; das stürzt ohne Uhr ab. WASI stellt die Uhr
//! als Import (`clock_time_get`) — die wenigen WASI-Funktionen liefert
//! `engineWasm.ts` selbst, es braucht keine Laufzeit-Bibliothek.
//!
//! Ein Thread; die Ausgabe des letzten Aufrufs bleibt bis zum nächsten stehen.

use std::cell::RefCell;

#[link(wasm_import_module = "env")]
extern "C" {
    fn hma_progress(ptr: *const u8, len: usize);
}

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
    OUT.with(|o| *o.borrow_mut() = Vec::new());
    let bytes = std::slice::from_raw_parts(ptr, len);
    let mut progress = |msg: &str| unsafe { hma_progress(msg.as_ptr(), msg.len()) };
    let (status, out) = match std::str::from_utf8(bytes) {
        Err(e) => (1, format!("Eingabe ist kein UTF-8: {e}").into_bytes()),
        Ok(input) => match crate::call(op, input, &mut progress) {
            Ok(v) => (0, v),
            Err(s) => (1, s.into_bytes()),
        },
    };
    OUT.with(|o| *o.borrow_mut() = out);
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

#[no_mangle]
pub extern "C" fn hma_out_clear() {
    OUT.with(|o| *o.borrow_mut() = Vec::new());
}
