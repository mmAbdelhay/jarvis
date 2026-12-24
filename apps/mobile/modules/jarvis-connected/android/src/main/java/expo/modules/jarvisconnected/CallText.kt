package expo.modules.jarvisconnected

/** Text from the ring, made safe to draw over the lock screen. Pure: no Android classes. */
object CallText {
  const val MAX_LEN = 40

  private val INVISIBLE = Regex("[\\u202A-\\u202E\\u2066-\\u2069\\u200E\\u200F\\u061C\\u200B-\\u200D\\u2060\\uFEFF]")
  private val SPACE = Regex("\\s+")
  private val LOGIN = Regex("^@(\\S+)\\s+(.*)$", RegexOption.DOT_MATCHES_ALL)

  /** Bidi controls and zero-width characters out, whitespace collapsed, capped with an ellipsis. */
  fun clean(raw: String, max: Int = MAX_LEN): String {
    val t = SPACE.replace(INVISIBLE.replace(raw, ""), " ").trim()
    if (t.codePointCount(0, t.length) <= max) return t
    return t.substring(0, t.offsetByCodePoints(0, max)).trimEnd() + "…"
  }

  /** The first letter or digit, uppercased; "?" when there is none. */
  fun initial(name: String): String {
    val t = clean(name, 200)
    var i = 0
    while (i < t.length) {
      val cp = t.codePointAt(i)
      if (Character.isLetterOrDigit(cp)) return String(Character.toChars(cp)).uppercase()
      i += Character.charCount(cp)
    }
    return "?"
  }

  /** (big name, subtitle). A caller from JS shows `title` over `body`; a push only has "Jarvis"
   *  and "@login is calling", so the login is split off the body. All of it cleaned. */
  fun display(title: String, body: String, caller: String): Pair<String, String> {
    if (caller.isEmpty()) {
      val m = LOGIN.find(clean(body, 200))
      if (m != null) return Pair(clean("@" + m.groupValues[1]), clean(m.groupValues[2], 120))
    }
    return Pair(clean(title), clean(body, 120))
  }
}
