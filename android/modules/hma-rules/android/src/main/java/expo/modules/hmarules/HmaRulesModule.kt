package expo.modules.hmarules

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Regelmodul (Pilot 2026-12-09): synchroner Durchgriff auf die native
 * Bibliothek `libhma_rules.so` (Rust-Crate `rules/`, JNI-Ausgang
 * `rules/src/android.rs`).
 *
 * Antwort von `call` = ein Zeichen Status + Text:
 *   `+<Ergebnis-JSON>`  ·  `-<Eingabe abgelehnt>`  ·  `!<Modul nicht benutzbar>`
 * Gegenstück in der App: `android/src/core/rulesNative.ts`.
 */
class HmaRulesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HmaRules")

    Function("call") { op: Int, input: String ->
      if (loaded) nativeCall(op, input) else "!" + (loadError ?: "libhma_rules nicht geladen")
    }
  }

  private external fun nativeCall(op: Int, input: String): String

  companion object {
    private var loadError: String? = null

    private val loaded: Boolean = try {
      System.loadLibrary("hma_rules")
      true
    } catch (e: UnsatisfiedLinkError) {
      loadError = e.message
      false
    }
  }
}
