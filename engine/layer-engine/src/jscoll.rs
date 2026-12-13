//! JS-Sammlungen mit Einfügefolge.
//!
//! `JsMap<K,V>` ersetzt `Map`, `JsSet<T>` ersetzt `Set`: Iterationsreihenfolge = Einfügefolge
//! (IndexMap/IndexSet), `delete` erhält die Reihenfolge der übrigen Einträge (wie JS;
//! darum `shift_remove`, nie `swap_remove`). Serialisierung im kanonischen Format:
//! `{"$map":[[k,v],…]}` bzw. `{"$set":[v,…]}` in Einfügefolge.
//!
//! Dazu Helfer für Zahlfelder, die `NaN`/`±Infinity` tragen können (canon: → `null`):
//! `nanull` (f64), `nanull_opt` (Option<f64>: null ⇔ undefined/null ODER nicht-endlich — im
//! Dump nicht unterscheidbar, Rückrichtung ergibt None), `nanull_vec` (Vec<f64>, Lücken → NaN)
//! und `de_some` für `Option<Option<T>>`-Felder (undefined ⇔ Feld fehlt, null ⇔ `Some(None)`).

use indexmap::{IndexMap, IndexSet};
use serde::de::{Deserializer, Error as DeError, MapAccess, Visitor};
use serde::ser::{SerializeMap, SerializeSeq, Serializer};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::hash::Hash;
use std::ops::{Deref, DerefMut};

/* ═══ JsMap ═══════════════════════════════════════════════════════════ */

/// `Map` aus JS: Einfügefolge, Schlüssel per Hash/Eq (JS SameValueZero — bei f64-Schlüsseln
/// in `src/` nie NaN; Zahl-Schlüssel sind dort Ganzzahlen → `usize`/`i64` verwenden).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsMap<K: Hash + Eq, V>(pub IndexMap<K, V>);

impl<K: Hash + Eq, V> Default for JsMap<K, V> {
    fn default() -> Self { JsMap(IndexMap::new()) }
}

impl<K: Hash + Eq, V> JsMap<K, V> {
    /// `new Map()`
    pub fn new() -> Self { JsMap(IndexMap::new()) }
    /// `map.set(k, v)` — bestehender Schlüssel behält seinen Platz (wie JS); liefert den alten Wert.
    pub fn insert(&mut self, k: K, v: V) -> Option<V> { self.0.insert(k, v) }
    /// `map.set(k, v)` als JS-Idiom (Rückgabe der Map ist in Rust unnötig) — Alias auf `insert`.
    pub fn set(&mut self, k: K, v: V) { self.0.insert(k, v); }
    /// `map.get(k)` (undefined → None)
    pub fn get<Q: ?Sized + Hash + indexmap::Equivalent<K>>(&self, k: &Q) -> Option<&V> { self.0.get(k) }
    pub fn get_mut<Q: ?Sized + Hash + indexmap::Equivalent<K>>(&mut self, k: &Q) -> Option<&mut V> { self.0.get_mut(k) }
    /// `map.has(k)`
    pub fn has<Q: ?Sized + Hash + indexmap::Equivalent<K>>(&self, k: &Q) -> bool { self.0.contains_key(k) }
    /// `map.delete(k)` — Reihenfolge der übrigen Einträge bleibt (shift_remove); true, wenn vorhanden war.
    pub fn delete<Q: ?Sized + Hash + indexmap::Equivalent<K>>(&mut self, k: &Q) -> bool { self.0.shift_remove(k).is_some() }
    /// `map.size`
    pub fn len(&self) -> usize { self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
    /// `for (const [k,v] of map)`
    pub fn iter(&self) -> indexmap::map::Iter<'_, K, V> { self.0.iter() }
    pub fn iter_mut(&mut self) -> indexmap::map::IterMut<'_, K, V> { self.0.iter_mut() }
    /// `map.keys()`
    pub fn keys(&self) -> indexmap::map::Keys<'_, K, V> { self.0.keys() }
    /// `map.values()`
    pub fn values(&self) -> indexmap::map::Values<'_, K, V> { self.0.values() }
    pub fn values_mut(&mut self) -> indexmap::map::ValuesMut<'_, K, V> { self.0.values_mut() }
    /// `map.clear()`
    pub fn clear(&mut self) { self.0.clear() }
    /// `map.get(k) ?? (map.set(k, default), map.get(k))` — das verbreitete JS-Idiom
    /// `if(!m.has(k)) m.set(k, []); m.get(k).push(x)`.
    pub fn entry_or_insert_with<F: FnOnce() -> V>(&mut self, k: K, f: F) -> &mut V { self.0.entry(k).or_insert_with(f) }
}

impl<K: Hash + Eq, V> Deref for JsMap<K, V> {
    type Target = IndexMap<K, V>;
    fn deref(&self) -> &IndexMap<K, V> { &self.0 }
}
impl<K: Hash + Eq, V> DerefMut for JsMap<K, V> {
    fn deref_mut(&mut self) -> &mut IndexMap<K, V> { &mut self.0 }
}
impl<K: Hash + Eq, V> FromIterator<(K, V)> for JsMap<K, V> {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(iter: I) -> Self { JsMap(IndexMap::from_iter(iter)) }
}
impl<'a, K: Hash + Eq, V> IntoIterator for &'a JsMap<K, V> {
    type Item = (&'a K, &'a V);
    type IntoIter = indexmap::map::Iter<'a, K, V>;
    fn into_iter(self) -> Self::IntoIter { self.0.iter() }
}
impl<K: Hash + Eq, V> IntoIterator for JsMap<K, V> {
    type Item = (K, V);
    type IntoIter = indexmap::map::IntoIter<K, V>;
    fn into_iter(self) -> Self::IntoIter { self.0.into_iter() }
}

impl<K: Hash + Eq + Serialize, V: Serialize> Serialize for JsMap<K, V> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        struct Pairs<'a, K: Hash + Eq, V>(&'a IndexMap<K, V>);
        impl<'a, K: Hash + Eq + Serialize, V: Serialize> Serialize for Pairs<'a, K, V> {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                let mut seq = s.serialize_seq(Some(self.0.len()))?;
                for (k, v) in self.0.iter() { seq.serialize_element(&(k, v))?; }
                seq.end()
            }
        }
        let mut m = s.serialize_map(Some(1))?;
        m.serialize_entry("$map", &Pairs(&self.0))?;
        m.end()
    }
}

impl<'de, K: Hash + Eq + Deserialize<'de>, V: Deserialize<'de>> Deserialize<'de> for JsMap<K, V> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V_<K, V>(std::marker::PhantomData<(K, V)>);
        impl<'de, K: Hash + Eq + Deserialize<'de>, V: Deserialize<'de>> Visitor<'de> for V_<K, V> {
            type Value = JsMap<K, V>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("{\"$map\":[[k,v],…]}") }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out: Option<JsMap<K, V>> = None;
                while let Some(key) = a.next_key::<String>()? {
                    if key == "$map" {
                        let pairs: Vec<(K, V)> = a.next_value()?;
                        out = Some(pairs.into_iter().collect());
                    } else {
                        return Err(A::Error::custom(format!("JsMap: unerwarteter Schlüssel {key:?} (erwartet \"$map\")")));
                    }
                }
                out.ok_or_else(|| A::Error::custom("JsMap: \"$map\" fehlt"))
            }
        }
        d.deserialize_map(V_(std::marker::PhantomData))
    }
}

/* ═══ JsSet ═══════════════════════════════════════════════════════════ */

/// `Set` aus JS: Einfügefolge; `delete` erhält die Reihenfolge (shift_remove).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsSet<T: Hash + Eq>(pub IndexSet<T>);

impl<T: Hash + Eq> Default for JsSet<T> {
    fn default() -> Self { JsSet(IndexSet::new()) }
}

impl<T: Hash + Eq> JsSet<T> {
    /// `new Set()`
    pub fn new() -> Self { JsSet(IndexSet::new()) }
    /// `set.add(x)` — true, wenn neu (JS gibt das Set zurück; der Rückgabewert ist Zugabe).
    pub fn add(&mut self, x: T) -> bool { self.0.insert(x) }
    /// Alias auf `add` (Rust-Idiom).
    pub fn insert(&mut self, x: T) -> bool { self.0.insert(x) }
    /// `set.has(x)`
    pub fn has<Q: ?Sized + Hash + indexmap::Equivalent<T>>(&self, x: &Q) -> bool { self.0.contains(x) }
    /// `set.delete(x)` — Reihenfolge der übrigen bleibt.
    pub fn delete<Q: ?Sized + Hash + indexmap::Equivalent<T>>(&mut self, x: &Q) -> bool { self.0.shift_remove(x) }
    /// `set.size`
    pub fn len(&self) -> usize { self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
    /// `for (const x of set)` / `[...set]`
    pub fn iter(&self) -> indexmap::set::Iter<'_, T> { self.0.iter() }
    /// `set.clear()`
    pub fn clear(&mut self) { self.0.clear() }
    /// `[...set][0]` bzw. `set.values().next().value`
    pub fn first(&self) -> Option<&T> { self.0.first() }
}

impl<T: Hash + Eq> Deref for JsSet<T> {
    type Target = IndexSet<T>;
    fn deref(&self) -> &IndexSet<T> { &self.0 }
}
impl<T: Hash + Eq> DerefMut for JsSet<T> {
    fn deref_mut(&mut self) -> &mut IndexSet<T> { &mut self.0 }
}
impl<T: Hash + Eq> FromIterator<T> for JsSet<T> {
    fn from_iter<I: IntoIterator<Item = T>>(iter: I) -> Self { JsSet(IndexSet::from_iter(iter)) }
}
impl<'a, T: Hash + Eq> IntoIterator for &'a JsSet<T> {
    type Item = &'a T;
    type IntoIter = indexmap::set::Iter<'a, T>;
    fn into_iter(self) -> Self::IntoIter { self.0.iter() }
}
impl<T: Hash + Eq> IntoIterator for JsSet<T> {
    type Item = T;
    type IntoIter = indexmap::set::IntoIter<T>;
    fn into_iter(self) -> Self::IntoIter { self.0.into_iter() }
}

impl<T: Hash + Eq + Serialize> Serialize for JsSet<T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        struct Items<'a, T: Hash + Eq>(&'a IndexSet<T>);
        impl<'a, T: Hash + Eq + Serialize> Serialize for Items<'a, T> {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                let mut seq = s.serialize_seq(Some(self.0.len()))?;
                for x in self.0.iter() { seq.serialize_element(x)?; }
                seq.end()
            }
        }
        let mut m = s.serialize_map(Some(1))?;
        m.serialize_entry("$set", &Items(&self.0))?;
        m.end()
    }
}

impl<'de, T: Hash + Eq + Deserialize<'de>> Deserialize<'de> for JsSet<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V_<T>(std::marker::PhantomData<T>);
        impl<'de, T: Hash + Eq + Deserialize<'de>> Visitor<'de> for V_<T> {
            type Value = JsSet<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("{\"$set\":[…]}") }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out: Option<JsSet<T>> = None;
                while let Some(key) = a.next_key::<String>()? {
                    if key == "$set" {
                        let items: Vec<T> = a.next_value()?;
                        out = Some(items.into_iter().collect());
                    } else {
                        return Err(A::Error::custom(format!("JsSet: unerwarteter Schlüssel {key:?} (erwartet \"$set\")")));
                    }
                }
                out.ok_or_else(|| A::Error::custom("JsSet: \"$set\" fehlt"))
            }
        }
        d.deserialize_map(V_(std::marker::PhantomData))
    }
}

/* ═══ Zahlfelder mit NaN/±Infinity ════════════════════════════════════ */

/// `#[serde(with = "jscoll::nanull")]` für `f64`: nicht-endlich → `null`, `null` → NaN.
/// (serde_json schreibt nicht-endliche f64 ohnehin als `null`; die Rückrichtung `null → f64`
/// schlägt ohne diesen Helfer fehl.)
pub mod nanull {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    pub fn serialize<S: Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
        if x.is_finite() { x.serialize(s) } else { s.serialize_none() }
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
        Ok(Option::<f64>::deserialize(d)?.unwrap_or(f64::NAN))
    }
}

/// `#[serde(with = "jscoll::nanull_opt")]` für `Option<f64>`: None ODER nicht-endlich → `null`;
/// `null` → None (NaN und null/undefined sind im Dump nicht unterscheidbar — Feld nur dort
/// verwenden, wo der JS-Wert `null`/`undefined` sein kann und NaN ausgeschlossen ist).
pub mod nanull_opt {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    pub fn serialize<S: Serializer>(x: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
        match x { Some(v) if v.is_finite() => v.serialize(s), _ => s.serialize_none() }
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
        Option::<f64>::deserialize(d)
    }
}

/// `#[serde(with = "jscoll::nanull_vec")]` für `Vec<f64>` (Array/Float64Array): Einträge, die
/// nicht endlich sind, → `null`; `null` (auch Lücke/undefined im JS-Array) → NaN.
pub mod nanull_vec {
    use serde::ser::SerializeSeq;
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(v: &Vec<f64>, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(v.len()))?;
        for x in v { if x.is_finite() { seq.serialize_element(x)?; } else { seq.serialize_element(&Option::<f64>::None)?; } }
        seq.end()
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<f64>, D::Error> {
        Ok(Vec::<Option<f64>>::deserialize(d)?.into_iter().map(|x| x.unwrap_or(f64::NAN)).collect())
    }
}

/// `Option<Option<T>>`-Felder, bei denen JS `undefined` (Feld fehlt) und `null` unterscheidet:
/// `#[serde(default, deserialize_with = "jscoll::de_some", skip_serializing_if = "Option::is_none")]`.
/// Serialisierung: `None` → Feld fehlt, `Some(None)` → `null`, `Some(Some(x))` → x.
/// Deserialisierung: fehlend → `None` (default), `null` → `Some(None)`, sonst `Some(Some(x))`.
pub fn de_some<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Serialisierungs-Helfer für `Vec<Option<T>>`-Felder ist nicht nötig: serde schreibt `None`
/// als `null` (= canon für undefined/null in Arrays) und liest `null` als `None`.
#[allow(dead_code)]
fn _doc_only() {}

/* ═══ Tests ═══════════════════════════════════════════════════════════ */
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_roundtrip_order() {
        let mut m: JsMap<i64, Vec<usize>> = JsMap::new();
        m.set(5, vec![1]);
        m.set(-1, vec![]);
        m.set(3, vec![2, 3]);
        m.delete(&-1);
        m.set(-1, vec![9]); // wieder hinten
        let s = serde_json::to_string(&m).unwrap();
        assert_eq!(s, r#"{"$map":[[5,[1]],[3,[2,3]],[-1,[9]]]}"#);
        let back: JsMap<i64, Vec<usize>> = serde_json::from_str(&s).unwrap();
        assert_eq!(back, m);
    }

    #[test]
    fn set_roundtrip_order() {
        let mut s: JsSet<String> = JsSet::new();
        s.add("b".into());
        s.add("a".into());
        s.add("b".into());
        let j = serde_json::to_string(&s).unwrap();
        assert_eq!(j, r#"{"$set":["b","a"]}"#);
        let back: JsSet<String> = serde_json::from_str(&j).unwrap();
        assert_eq!(back, s);
    }

    #[derive(Serialize, Deserialize, Debug)]
    struct N {
        #[serde(with = "nanull")]
        a: f64,
        #[serde(with = "nanull_vec")]
        v: Vec<f64>,
        #[serde(default, deserialize_with = "de_some", skip_serializing_if = "Option::is_none")]
        u: Option<Option<u8>>,
    }

    #[test]
    fn nan_null_and_undefined() {
        let n = N { a: f64::NAN, v: vec![1.0, f64::INFINITY], u: Some(None) };
        let s = serde_json::to_string(&n).unwrap();
        assert_eq!(s, r#"{"a":null,"v":[1.0,null],"u":null}"#);
        let b: N = serde_json::from_str(&s).unwrap();
        assert!(b.a.is_nan() && b.v[1].is_nan() && b.u == Some(None));
        let c: N = serde_json::from_str(r#"{"a":1,"v":[]}"#).unwrap();
        assert!(c.u.is_none());
        let d: N = serde_json::from_str(r#"{"a":1,"v":[],"u":7}"#).unwrap();
        assert_eq!(d.u, Some(Some(7)));
        let e = N { a: 1.0, v: vec![], u: None };
        assert_eq!(serde_json::to_string(&e).unwrap(), r#"{"a":1.0,"v":[]}"#);
    }
}
