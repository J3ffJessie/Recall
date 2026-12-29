// Logic for Capture.qml that needs no QML, so test/model.test.mjs can load it.

var TYPES = ["til", "fix", "read", "task"]

function newId() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function(c) {
    var n = Math.floor(Math.random() * 16)
    return (c === "x" ? n : (n & 3) | 8).toString(16)
  })
}

function parseTags(text) {
  var seen = ({})
  return String(text || "").split(/[\s,]+/).map(function(word) {
    return word.replace(/^#+/, "").toLowerCase()
  }).filter(function(tag) {
    if (!tag || seen["#" + tag]) return false
    seen["#" + tag] = true
    return true
  })
}

// What a draft holds once it is saved.
function draftContent(draft) {
  return {
    type: draft.type,
    text: draft.text,
    tags: parseTags(draft.tags),
    source: String(draft.source || "").trim() || null,
    shareable: draft.shareable === true
  }
}

function noteContent(note) {
  return { type: note.type, text: note.text, tags: note.tags, source: note.source, shareable: note.shareable }
}

// The one JSON message `recall add --json -` reads from standard input. With
// `expected`, a list of contents, it only replaces a note that has one of them.
function message(id, draft, expected) {
  return JSON.stringify(Object.assign({ v: 1, id: id }, draftContent(draft), expected ? { expected: expected } : {}))
}

// Returns { ok: true } or { ok: false, code, message }.
function parseReply(exitCode, output) {
  var reply = null
  try { reply = JSON.parse(output) } catch (e) { reply = null }
  if (exitCode === 0 && reply && reply.ok === true) return { ok: true }
  var error = reply && reply.ok === false && reply.error ? reply.error : ({})
  return { ok: false, code: String(error.code || "REPLY"), message: String(error.message || "") }
}

// The save states. Phases: editing, saving, stopping (timed out, waiting for
// the helper to end, so a retry can never race it).
// Returns { phase, action }, where action is what the overlay must do now:
//   start   run the helper          stop    end the helper
//   saved   clear the draft, close  fail    show the error, reopening if closed
//   close   close, keep the draft   ""      nothing
function step(phase, event, reply) {
  if (phase === "editing") {
    if (event === "submit") return { phase: "saving", action: "start" }
    if (event === "dismiss") return { phase: "editing", action: "close" }
  } else if (event === "finished") {
    return { phase: "editing", action: reply && reply.ok ? "saved" : "fail" }
  } else if (phase === "saving" && event === "timeout") {
    return { phase: "stopping", action: "stop" }
  }
  return { phase: phase, action: "" }
}

// ---- notes view

// The most the notes view reads. The command is asked to stay within it, and
// the view stops one that does not.
var MAX_LIST_BYTES = 8000000

// Collects output in chunks up to a limit. Past it, everything is dropped and
// add() returns false.
function collector(limit) {
  var chunks = []
  var size = 0
  return {
    add: function(chunk) {
      size += chunk.length
      if (size > limit) chunks = []
      else chunks.push(chunk)
      return size <= limit
    },
    // The whole output, or "" when it was too long.
    text: function() { return chunks.join("") }
  }
}

// The reply of `recall list --json --max-bytes`: { notes, more }, or null when
// it failed.
function parseNotes(exitCode, output) {
  try {
    var reply = JSON.parse(output)
    return exitCode === 0 && reply && Array.isArray(reply.notes) ? { notes: reply.notes, more: reply.more === true } : null
  } catch (e) {
    return null
  }
}

// Every word must match, as in `recall search`. A type's name matches too.
function filterNotes(notes, text) {
  var words = String(text).toLowerCase().split(/\s+/).filter(Boolean)
  return notes.filter(function(note) {
    var all = [note.text, note.source || "", note.tags.join(" "), note.type].join("\n").toLowerCase()
    return words.every(function(word) { return all.indexOf(word) !== -1 })
  })
}

function title(text) {
  return String(text).trim().split(/\r?\n/)[0].trim().slice(0, 200)
}

function noteDraft(note) {
  return { type: note.type, text: note.text, tags: note.tags.join(", "), source: note.source || "", shareable: note.shareable }
}

// ---- voice

// What Hex and Voxtype were seen to write for each type, or plausibly would.
var SPOKEN_TYPES = {
  til: ["til", "till", "t i l", "t l", "today i learned", "learned"],
  fix: ["fix", "fixed"],
  read: ["read", "red", "reed", "reading", "review", "reeve"],
  task: ["task", "tasks", "test", "tusk", "tass", "to do", "todo"]
}

function spokenTags(text) {
  var words = String(text).split(/[\s,]+/).map(function(word) { return word.replace(/[.!?;:]+$/, "") })
  return parseTags(words.filter(function(word) { return word.toLowerCase() !== "and" }).join(" ")).join(", ")
}

// "Example dot com slash docs." becomes https://example.com/docs. Anything that
// does not read as a web address stays as it was said.
function spokenSource(text) {
  var said = String(text).trim().replace(/[.,!?;]+$/, "")
  var url = said
  var symbols = { dot: ".", slash: "/", colon: ":", dash: "-", hyphen: "-", underscore: "_" }
  for (var name in symbols) url = url.replace(new RegExp("\\s*\\b" + name + "\\b\\s*", "gi"), symbols[name])
  var match = /^(https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})((?:[\/:?#]\S*)?)$/i.exec(url)
  return match ? (match[1] || "https://").toLowerCase() + match[2].toLowerCase() + match[3] : said
}

// Words that mean a sentence was said, not a list of tags.
var NOT_TAGS = /^(a|an|are|at|be|but|by|can|do|for|from|had|has|have|i|in|is|it|must|my|no|not|of|on|or|should|that|the|they|this|to|was|we|were|will|with)$/i

function looksLikeTags(tags) {
  var words = tags ? tags.split(", ") : []
  return words.length > 0 && words.length <= 5 && !words.some(function(word) { return NOT_TAGS.test(word) })
}

// Reads one spoken phrase. Returns null when it is ordinary text, or
// { command, value, heard }. Commands everywhere: notes, new, close, clear. In
// the form: type, tags, source, focus, shareable, save. In the notes view:
// open, move, filter. Deleting always takes the keyboard.
function parseVoice(text, view) {
  var match = /^\s*(?:re[\s-]?call|recoil)\b[\s,.:;!?-]*([^\n]+?)\s*$/i.exec(String(text))
  if (!match) return null
  var said = match[1]
  var plain = said.toLowerCase().replace(/[.,!?;:]+/g, " ").replace(/\s+/g, " ").trim()
  function result(command, value) { return { command: command, value: value, heard: plain } }

  var inNotes = view === "notes"
  if (/^(show |open )?(my |the |saved )*(notes|list)$/.test(plain)) return result("notes", null)
  if (plain === "new note" || (inNotes && plain === "new")) return result("new", null)
  if (/^(close|cancel)( it| this)?$/.test(plain)) return result("close", null)
  if (/^(clear|erase)( it| this)?$/.test(plain)) return result("clear", null)
  if (inNotes) {
    if (/^(open|edit)( it| this)?$/.test(plain)) return result("open", null)
    if (/^(next|down)$/.test(plain)) return result("move", 1)
    if (/^(previous|up)$/.test(plain)) return result("move", -1)
  }

  var type = plain.replace(/^(set )?(the )?type (to )?|^(as )?an? /, "")
  for (var name in SPOKEN_TYPES) if (SPOKEN_TYPES[name].indexOf(type) !== -1) return result(inNotes ? "filter" : "type", name)

  var tags = /^(?:add )?(?:the )?tags?\b[\s,.:]*(.+)$/i.exec(said)
  if (tags && looksLikeTags(spokenTags(tags[1]))) {
    return inNotes ? result("filter", spokenTags(tags[1]).replace(/,/g, "")) : result("tags", spokenTags(tags[1]))
  }
  if (inNotes) return null

  if (/^(make it |mark it )?(shareable|sharable|share able)$/.test(plain)) return result("shareable", true)
  if (/^(make it |mark it )?(not shareable|not sharable|not share able|private)$/.test(plain)) return result("shareable", false)
  if (/^(save|safe)( it| this)?$/.test(plain)) return result("save", null)

  var field = /^(?:go to )?(?:the )?(?:(text|note)|(tags?)|(source link|source|link))$/.exec(plain)
  if (field) return result("focus", field[1] ? "text" : field[2] ? "tags" : "source")
  var source = /^(?:the )?(?:source link|source|link)\b[\s,.:]*(.+)$/i.exec(said)
  // Only a web address. "Recall source control was down" is a note.
  if (source && /^https?:/.test(spokenSource(source[1]))) return result("source", spokenSource(source[1]))
  return null
}

// The text added to `before` to make `after`, as { start, text }, or null if
// anything was also removed.
function insertion(before, after) {
  var added = after.length - before.length
  if (added <= 0) return null
  var start = 0
  while (start < before.length && before[start] === after[start]) start++
  if (before.slice(start) !== after.slice(start + added)) return null
  return { start: start, text: after.slice(start, start + added) }
}

// Dictation tools paste a phrase at once or type it far faster than a person.
function isDictated(length, changes, elapsedMs) {
  return length > 1 && (changes === 1 || elapsedMs / length < 15)
}

// ---- the keys that open recall

// Hyprland cannot say what a key from a Lua config runs, so a key is known by
// its description, here and in install.sh. The first free key is suggested.
var OPENERS = [
  { name: "capture", description: "Recall capture", payload: "",
    keys: ["SUPER + N", "SUPER + CTRL + N", "SUPER + CTRL + SHIFT + N", "SUPER + CTRL + J"] },
  { name: "notes", description: "Recall notes", payload: " notes",
    keys: ["SUPER + ALT + N", "SUPER + CTRL + ALT + N", "SUPER + SHIFT + ALT + N", "SUPER + CTRL + ALT + J"] }
]

// What `hyprctl binds -j` printed as [{ key, description }], or null.
function parseBinds(exitCode, output) {
  if (exitCode !== 0) return null
  try {
    var binds = JSON.parse(output)
    if (!Array.isArray(binds)) return null
    return binds.map(function(bind) {
      var mask = Number(bind.modmask) || 0
      var parts = [[64, "SUPER"], [4, "CTRL"], [1, "SHIFT"], [8, "ALT"]].filter(function(mod) { return mask & mod[0] }).map(function(mod) { return mod[1] })
      return { key: parts.concat(String(bind.key || "code:" + bind.keycode).toUpperCase()).join(" + "), description: String(bind.description || "") }
    })
  } catch (e) {
    return null
  }
}

function boundKeys(binds) {
  var found = {}
  OPENERS.forEach(function(opener) {
    found[opener.name] = binds.filter(function(bind) { return bind.description === opener.description })
      .map(function(bind) { return bind.key }).join(", ")
  })
  return found
}

// The lines for bindings.lua that set up the missing keys.
function bindLines(binds, pluginId) {
  var bound = boundKeys(binds)
  return OPENERS.filter(function(opener) { return !bound[opener.name] }).map(function(opener) {
    var free = opener.keys.filter(function(key) { return !binds.some(function(bind) { return bind.key === key }) })
    return 'o.bind("' + (free[0] || opener.keys[0]) + '", "' + opener.description + '", "omarchy-shell shell toggle ' + pluginId + opener.payload + '")'
  }).join("\n")
}

if (typeof module !== "undefined") {
  module.exports = {
    TYPES: TYPES, newId: newId, parseTags: parseTags, draftContent: draftContent, noteContent: noteContent, message: message, parseReply: parseReply, step: step,
    MAX_LIST_BYTES: MAX_LIST_BYTES, collector: collector, parseNotes: parseNotes, filterNotes: filterNotes, title: title, noteDraft: noteDraft,
    spokenTags: spokenTags, spokenSource: spokenSource, parseVoice: parseVoice, insertion: insertion, isDictated: isDictated,
    parseBinds: parseBinds, boundKeys: boundKeys, bindLines: bindLines
  }
}
