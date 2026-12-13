//! Android-Ausgang (JNI). Gegenstück: `android/modules/hma-rules`,
//! Klasse `expo.modules.hmarules.HmaRulesModule`, Methode `nativeCall`.
//!
//! Antwort = ein Zeichen Status + Text: `+<Ergebnis-JSON>`, `-<Eingabe
//! abgelehnt>` oder `!<Modul nicht benutzbar>`. Eine Panik darf die
//! JNI-Grenze nicht überqueren (das beendete die App) — sie wird abgefangen
//! und als `!` gemeldet; die App rechnet dann mit TypeScript weiter.

use std::panic::{catch_unwind, AssertUnwindSafe};

use jni::objects::{JObject, JString};
use jni::sys::{jint, jstring};
use jni::JNIEnv;

#[no_mangle]
pub extern "system" fn Java_expo_modules_hmarules_HmaRulesModule_nativeCall<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    op: jint,
    input: JString<'local>,
) -> jstring {
    let answer = match env.get_string(&input) {
        Err(e) => format!("!Eingabe nicht lesbar: {e}"),
        Ok(java_str) => {
            let input: String = java_str.into();
            match catch_unwind(AssertUnwindSafe(|| crate::call(op as u32, &input))) {
                Ok(Ok(s)) => format!("+{s}"),
                Ok(Err(s)) => format!("-{s}"),
                Err(_) => "!Panik im Regelmodul".to_string(),
            }
        }
    };
    match env.new_string(answer) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}
