//! Zeitmessung eines Aufrufs ohne WebAssembly:
//!   cargo run --release --example bench -- <op> <eingabe.json> [wiederholungen]
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let op: u32 = args[1].parse().expect("op");
    let input = std::fs::read_to_string(&args[2]).expect("Eingabe");
    let n: u32 = args.get(3).map(|s| s.parse().expect("n")).unwrap_or(200);
    let mut len = 0;
    let t = Instant::now();
    for _ in 0..n {
        len = hma_rules::call(op, &input).expect("Aufruf").len();
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / n as f64;
    println!("op {op}: {ms:.3} ms je Aufruf, Eingabe {} KB, Ausgabe {len} Bytes", input.len() / 1024);
    // Vergleichswert: nur Einlesen des JSON-Texts (allgemeiner Baum, obere Schranke).
    let t = Instant::now();
    for _ in 0..n {
        let v: serde_json::Value = serde_json::from_str(&input).expect("JSON");
        std::hint::black_box(&v);
    }
    println!("   nur JSON einlesen (allgemein): {:.3} ms", t.elapsed().as_secs_f64() * 1000.0 / n as f64);
}
