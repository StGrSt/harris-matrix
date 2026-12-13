//! Dasselbe `call` wie im Browser, aber nativ — für den Vergleich nativ gegen
//! WebAssembly (`web/scripts/engine-parity.mts`).
//!
//!   cargo run --release --example native -- <op> <eingabe.json> <ausgabe.json>
//!
//! Exit-Code 0 = Ergebnis, 2 = Eingabe abgelehnt (Fehlertext in der Ausgabe-Datei).

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 4 {
        eprintln!("Aufruf: native <op> <eingabe.json> <ausgabe.json>");
        std::process::exit(1);
    }
    let op: u32 = args[1].parse().expect("op ist eine Zahl");
    let input = if args[2] == "-" { String::new() } else { std::fs::read_to_string(&args[2]).expect("Eingabe lesen") };
    let mut progress = |_msg: &str| {};
    match hma_engine::call(op, &input, &mut progress) {
        Ok(out) => std::fs::write(&args[3], out).expect("Ausgabe schreiben"),
        Err(msg) => {
            std::fs::write(&args[3], msg).expect("Ausgabe schreiben");
            std::process::exit(2);
        }
    }
}
