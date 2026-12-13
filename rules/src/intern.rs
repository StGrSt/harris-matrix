//! Ids → fortlaufende Nummern in der Reihenfolge des ersten Auftretens.
//!
//! JavaScript-`Map`/`Set` behalten die Einfüge-Reihenfolge; mit Nummern in
//! genau dieser Reihenfolge lässt sie sich über schlichte Vektoren abbilden.
//! Die Streufunktion bestimmt nur die Geschwindigkeit, nie ein Ergebnis —
//! über die Tabellen wird nirgends iteriert.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

use serde::Deserialize;

/// Eine Id aus der Eingabe — ohne Kopie, solange der JSON-Text sie ohne
/// Escape enthält. (`Vec<Cow<str>>` allein kopierte jede Id.)
#[derive(Deserialize)]
#[serde(transparent)]
pub struct Id<'a>(#[serde(borrow)] pub Cow<'a, str>);

pub fn as_strs<'a>(list: &'a [Id<'a>]) -> Vec<&'a str> {
    list.iter().map(|s| s.0.as_ref()).collect()
}

/// FNV-1a mit Nachmischung: schnell für kurze Ids. Kein Schutz gegen
/// absichtlich kollidierende Schlüssel — die Eingabe kommt vom eigenen Gerät.
#[derive(Default)]
pub struct IdHasher(u64);

impl Hasher for IdHasher {
    fn write(&mut self, bytes: &[u8]) {
        let mut h = if self.0 == 0 { 0xcbf2_9ce4_8422_2325 } else { self.0 };
        for &b in bytes {
            h = (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
        self.0 = h;
    }

    fn finish(&self) -> u64 {
        let mut h = self.0;
        h ^= h >> 32;
        h = h.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^ (h >> 29)
    }
}

pub type IdMap<K, V> = HashMap<K, V, BuildHasherDefault<IdHasher>>;
pub type IdSet<K> = HashSet<K, BuildHasherDefault<IdHasher>>;

pub struct Interner<'a> {
    index: IdMap<&'a str, u32>,
    names: Vec<&'a str>,
}

impl<'a> Interner<'a> {
    pub fn with_capacity(n: usize) -> Self {
        Self { index: IdMap::with_capacity_and_hasher(n, Default::default()), names: Vec::with_capacity(n) }
    }

    /// Nummer der Id; neu vergeben, wenn sie noch nicht vorkam.
    pub fn id(&mut self, s: &'a str) -> u32 {
        if let Some(&i) = self.index.get(s) {
            return i;
        }
        let i = self.names.len() as u32;
        self.index.insert(s, i);
        self.names.push(s);
        i
    }

    /// Nummer der Id, ohne eine neue zu vergeben.
    pub fn get(&self, s: &str) -> Option<u32> {
        self.index.get(s).copied()
    }

    pub fn name(&self, i: u32) -> &'a str {
        self.names[i as usize]
    }

    pub fn len(&self) -> usize {
        self.names.len()
    }

    /// Alle Ids in der Reihenfolge ihrer Nummern.
    pub fn names(&self) -> &[&'a str] {
        &self.names
    }

    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }
}

/// JavaScript-`Map` mit Nummern als Schlüssel: `keys` in Einfüge-Reihenfolge,
/// ein erneutes `set` behält den Platz und ersetzt den Wert.
pub struct OrdMap<V> {
    pub keys: Vec<u32>,
    val: Vec<Option<V>>,
}

impl<V> Default for OrdMap<V> {
    fn default() -> Self {
        Self { keys: Vec::new(), val: Vec::new() }
    }
}

impl<V> OrdMap<V> {
    pub fn get(&self, k: u32) -> Option<&V> {
        self.val.get(k as usize).and_then(|v| v.as_ref())
    }

    pub fn get_mut(&mut self, k: u32) -> Option<&mut V> {
        self.val.get_mut(k as usize).and_then(|v| v.as_mut())
    }

    pub fn has(&self, k: u32) -> bool {
        self.get(k).is_some()
    }

    pub fn set(&mut self, k: u32, v: V) {
        let i = k as usize;
        if self.val.len() <= i {
            self.val.resize_with(i + 1, || None);
        }
        if self.val[i].is_none() {
            self.keys.push(k);
        }
        self.val[i] = Some(v);
    }
}

/// JavaScript-`Set` mit Nummern: `keys` in Einfüge-Reihenfolge.
#[derive(Default)]
pub struct OrdSet {
    pub keys: Vec<u32>,
    flag: Vec<bool>,
}

impl OrdSet {
    pub fn has(&self, k: u32) -> bool {
        self.flag.get(k as usize).copied().unwrap_or(false)
    }

    /// true, wenn neu aufgenommen.
    pub fn add(&mut self, k: u32) -> bool {
        let i = k as usize;
        if self.flag.len() <= i {
            self.flag.resize(i + 1, false);
        }
        if self.flag[i] {
            return false;
        }
        self.flag[i] = true;
        self.keys.push(k);
        true
    }
}
