#!/usr/bin/env node

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_INDEX_PATH = process.env.CODEX_SESS_INDEX_PATH
  || path.join(os.homedir(), ".codex", "memories", "session-index.jsonl");
const MAX_RESULTS = 5;

main();

function main() {
  try {
    const argv = process.argv.slice(2);

    if (argv.length > 0) {
      handleCli(argv);
      return;
    }

    const raw = readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    handleHook(payload);
  } catch (error) {
    printJson({
      continue: true,
      systemMessage: `codex-sess hook failed: ${error.message}`,
    });
  }
}

function handleCli(argv) {
  const { positionals, options } = parseArgs(argv);
  const command = positionals[0];
  const indexPath = resolveIndexPath(options.index);

  if (command === "recent") {
    const records = sortRecords(loadLatestRecords(indexPath), options.cwd);
    const limit = getLimit(options.limit);
    printCliResult({
      index_path: indexPath,
      command: "recent",
      results: records.slice(0, limit),
    }, options.json);
    return;
  }

  if (command === "query") {
    const query = positionals.slice(1).join(" ").trim();
    const results = searchRecords(loadLatestRecords(indexPath), query, {
      cwd: options.cwd,
      limit: getLimit(options.limit),
    });

    printCliResult({
      index_path: indexPath,
      command: "query",
      query,
      results,
    }, options.json);
    return;
  }

  if (command === "show") {
    const sessionId = positionals[1];
    const record = sessionId ? loadLatestRecords(indexPath).find((item) => item.session_id === sessionId) : null;

    printCliResult({
      index_path: indexPath,
      command: "show",
      session_id: sessionId || null,
      result: record,
    }, options.json);
    return;
  }

  printCliUsage();
}

function handleHook(payload) {
  const eventName = payload.hook_event_name;

  if (eventName === "SessionStart") {
    printJson(buildAdditionalContextOutput("SessionStart", buildSessionStartContext(payload)));
    return;
  }

  if (eventName === "UserPromptSubmit") {
    printJson(buildAdditionalContextOutput("UserPromptSubmit", buildUserPromptContext(payload)));
    return;
  }

  if (eventName === "Stop") {
    handleStopHook(payload);
    return;
  }

  printJson({ continue: true });
}

function handleStopHook(payload) {
  const indexPath = resolveIndexPath();
  const latestRecords = loadLatestRecords(indexPath);
  const existing = latestRecords.find((record) => record.session_id === payload.session_id) || null;
  const transcript = loadTranscript(payload.transcript_path);
  const now = transcript.updated_at || new Date().toISOString();
  const manualSummary = extractManualSummary(transcript.last_user_message, payload.last_assistant_message);
  const autoSummary = buildAutoSummary(transcript.user_messages);
  const summary = manualSummary
    || (existing && existing.summary_source === "manual" ? existing.summary : null)
    || autoSummary
    || (existing ? existing.summary : null)
    || "Session recorded";

  const sessionId = payload.session_id || transcript.session_id || null;
  const record = {
    schema_version: 1,
    session_id: sessionId,
    turn_id: payload.turn_id || null,
    project: basenameSafe(payload.cwd || transcript.cwd),
    cwd: payload.cwd || transcript.cwd || null,
    transcript_path: payload.transcript_path || null,
    model: payload.model || null,
    started_at: (existing && existing.started_at) || transcript.started_at || now,
    updated_at: now,
    turn_count: transcript.turn_count,
    first_user_message: transcript.first_user_message,
    last_user_message: transcript.last_user_message,
    last_assistant_message: normalizeText(payload.last_assistant_message) || transcript.last_assistant_message,
    summary: truncate(summary, 220),
    summary_source: manualSummary
      ? "manual"
      : (existing && existing.summary_source === "manual" ? "manual" : "auto"),
    resume_command: sessionId ? `codex resume ${sessionId}` : null
  };

  if (record.session_id) {
    appendIndexRecord(indexPath, record);
  }

  printJson({ continue: true });
}

function buildSessionStartContext(payload) {
  const indexPath = resolveIndexPath();
  const records = loadLatestRecords(indexPath);
  const current = records.find((record) => record.session_id === payload.session_id);
  const recent = sortRecords(records, payload.cwd)
    .filter((record) => record.session_id !== payload.session_id)
    .slice(0, 2);
  const lines = [
    `codex-sess active. Local session index: ${displayPath(indexPath)}.`,
    "Use `$sess` for a one-line manual summary or to look up previous sessions."
  ];

  if (current && current.summary) {
    lines.push(`Current indexed summary: ${truncate(current.summary, 160)}`);
  } else if (recent.length > 0) {
    lines.push("Recent same-project sessions:");
    for (const record of recent) {
      lines.push(formatRecordForContext(record));
    }
  }

  return lines.join("\n");
}

function buildUserPromptContext(payload) {
  const prompt = normalizeText(payload.prompt);

  if (!prompt) {
    return "";
  }

  if (isManualSummaryPrompt(prompt)) {
    return "For this current-session summary request, reply with exactly one line that starts with `SUMMARY: ` and contains only the session summary.";
  }

  if (!isHistoryPrompt(prompt)) {
    return "";
  }

  const indexPath = resolveIndexPath();
  const records = loadLatestRecords(indexPath);
  const query = extractHistoryQuery(prompt);
  const results = query
    ? searchRecords(records, query, { cwd: payload.cwd, limit: 3 })
    : sortRecords(records, payload.cwd).slice(0, 3);

  if (results.length === 0) {
    return `codex-sess found no matching prior sessions in ${displayPath(indexPath)}.`;
  }

  const lines = [
    `codex-sess history hits from ${displayPath(indexPath)}:`,
    ...results.map(formatRecordForContext),
    "When useful, recommend the stored `resume_command` directly."
  ];

  return lines.join("\n");
}

function buildAdditionalContextOutput(eventName, additionalContext) {
  if (!additionalContext) {
    return { continue: true };
  }

  return {
    continue: true,
    hookSpecificOutput: {
      hookEventName: eventName,
      additionalContext
    }
  };
}

function loadTranscript(transcriptPath) {
  const result = {
    session_id: null,
    cwd: null,
    started_at: null,
    updated_at: null,
    turn_count: 0,
    user_messages: [],
    assistant_messages: [],
    first_user_message: null,
    last_user_message: null,
    last_assistant_message: null
  };

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return result;
  }

  const lines = safeReadFile(transcriptPath).split(/\r?\n/).filter(Boolean);

  for (const line of lines) {
    const entry = safeJsonParse(line);
    if (!entry) {
      continue;
    }

    if (!result.started_at && entry.timestamp) {
      result.started_at = entry.timestamp;
    }

    if (entry.timestamp) {
      result.updated_at = entry.timestamp;
    }

    if (entry.type === "session_meta") {
      result.session_id = entry.payload && entry.payload.id || result.session_id;
      result.cwd = entry.payload && entry.payload.cwd || result.cwd;
      result.started_at = entry.payload && entry.payload.timestamp || result.started_at;
      continue;
    }

    if (entry.type !== "response_item" || !entry.payload || entry.payload.type !== "message") {
      continue;
    }

    const role = entry.payload.role;
    const text = messageText(entry.payload.content);

    if (!text) {
      continue;
    }

    if (role === "user") {
      result.user_messages.push(text);
      result.first_user_message = result.first_user_message || text;
      result.last_user_message = text;
      result.turn_count += 1;
    } else if (role === "assistant") {
      result.assistant_messages.push(text);
      result.last_assistant_message = text;
    }
  }

  if (!result.updated_at) {
    try {
      result.updated_at = fs.statSync(transcriptPath).mtime.toISOString();
    } catch {
      result.updated_at = new Date().toISOString();
    }
  }

  if (!result.started_at) {
    result.started_at = result.updated_at;
  }

  return result;
}

function loadLatestRecords(indexPath) {
  if (!indexPath || !fs.existsSync(indexPath)) {
    return [];
  }

  const latest = new Map();

  for (const line of safeReadFile(indexPath).split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }

    const record = safeJsonParse(line);
    if (!record || !record.session_id) {
      continue;
    }

    latest.set(record.session_id, record);
  }

  return Array.from(latest.values());
}

function appendIndexRecord(indexPath, record) {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.appendFileSync(indexPath, `${JSON.stringify(record)}\n`, "utf8");
}

function searchRecords(records, query, options) {
  const normalizedQuery = normalizeText(query).toLowerCase();
  const queryTerms = normalizedQuery.split(/\s+/).filter(Boolean);
  const cwd = options.cwd || null;

  return records
    .map((record) => ({ record, score: scoreRecord(record, normalizedQuery, queryTerms, cwd) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }

      return compareTime(right.record.updated_at, left.record.updated_at);
    })
    .slice(0, options.limit || MAX_RESULTS)
    .map((item) => item.record);
}

function sortRecords(records, cwd) {
  return [...records].sort((left, right) => {
    const cwdDelta = sameCwd(right, cwd) - sameCwd(left, cwd);
    if (cwdDelta !== 0) {
      return cwdDelta;
    }

    return compareTime(right.updated_at, left.updated_at);
  });
}

function scoreRecord(record, normalizedQuery, queryTerms, cwd) {
  let score = 0;
  const summary = normalizeText(record.summary).toLowerCase();
  const searchable = normalizeText([
    record.project,
    record.cwd,
    record.summary,
    record.first_user_message,
    record.last_user_message,
    record.last_assistant_message
  ].filter(Boolean).join(" ")).toLowerCase();

  if (cwd && sameCwd(record, cwd)) {
    score += 30;
  }

  if (!normalizedQuery) {
    return score + 1;
  }

  if (summary.includes(normalizedQuery)) {
    score += 80;
  }

  if (searchable.includes(normalizedQuery)) {
    score += 40;
  }

  for (const term of queryTerms) {
    if (!term) {
      continue;
    }

    if (summary.includes(term)) {
      score += 20;
    }

    if (searchable.includes(term)) {
      score += 8;
    }
  }

  return score;
}

function extractManualSummary(prompt, assistantMessage) {
  const cleanPrompt = normalizeText(prompt);
  const cleanMessage = normalizeText(assistantMessage);

  if (!cleanPrompt || !cleanMessage || !isManualSummaryPrompt(cleanPrompt)) {
    return null;
  }

  const match = cleanMessage.match(/^SUMMARY:\s*(.+)$/i);
  if (!match) {
    return null;
  }

  return truncate(match[1], 220);
}

function buildAutoSummary(userMessages) {
  const meaningful = (userMessages || []).filter((item) => item && !isUtilityPrompt(item) && !isContextEnvelope(item));

  if (meaningful.length === 0) {
    return null;
  }

  const first = truncate(meaningful[0], 110);
  const last = truncate(meaningful[meaningful.length - 1], 90);

  if (first && last && first !== last) {
    return truncate(`${first} -> ${last}`, 220);
  }

  return last || first;
}

function isManualSummaryPrompt(prompt) {
  const value = normalizeText(prompt).toLowerCase();

  if (/继续|恢复|resume|history|search|find|之前|上次|以前|lookup|query/.test(value)) {
    return false;
  }

  if (value === "$sess") {
    return true;
  }

  if (value.includes("$sess")) {
    return /\$sess\s+(summary|summarize|总结|摘要|current|this session|当前|本次会话)/.test(value);
  }

  return /(总结|摘要|summary|summarize)/.test(value)
    && /(当前会话|本次会话|this session|current session)/.test(value)
    || false;
}

function isHistoryPrompt(prompt) {
  const value = normalizeText(prompt).toLowerCase();
  return /\$sess/.test(value)
    || /previous session|last session|last time|resume|history|earlier work|before|continue/.test(value)
    || /之前|上次|历史|恢复|继续|以前|做过什么/.test(value);
}

function extractHistoryQuery(prompt) {
  return normalizeText(prompt)
    .replace(/\$sess/gi, "")
    .replace(/\b(previous session|last session|last time|resume|history|continue)\b/gi, "")
    .replace(/[，。,.!?]/g, " ")
    .trim();
}

function isUtilityPrompt(prompt) {
  return /^\s*(\$sess|\/)/i.test(prompt);
}

function isContextEnvelope(prompt) {
  return /^\s*<environment_context>/i.test(prompt)
    || /^\s*<image/i.test(prompt);
}

function formatRecordForContext(record) {
  const updated = formatTime(record.updated_at);
  const summary = truncate(record.summary || record.last_user_message || "No summary", 100);
  return `- ${shortId(record.session_id)} | ${updated} | ${summary} | ${record.resume_command || "codex resume <session_id>"}`;
}

function printCliResult(payload, asJson) {
  if (asJson) {
    printJson(payload);
    return;
  }

  if (payload.command === "show") {
    if (!payload.result) {
      process.stdout.write("No matching session.\n");
      return;
    }

    process.stdout.write(`${formatRecordForContext(payload.result)}\n`);
    return;
  }

  const results = payload.results || [];
  if (results.length === 0) {
    process.stdout.write("No matching sessions.\n");
    return;
  }

  for (const record of results) {
    process.stdout.write(`${formatRecordForContext(record)}\n`);
  }
}

function printCliUsage() {
  process.stdout.write(
    [
      "Usage:",
      "  session-indexer.js recent [--cwd PATH] [--limit N] [--json]",
      "  session-indexer.js query <terms> [--cwd PATH] [--limit N] [--json]",
      "  session-indexer.js show <session_id> [--json]"
    ].join("\n") + "\n"
  );
}

function parseArgs(argv) {
  const positionals = [];
  const options = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (token === "--json") {
      options.json = true;
      continue;
    }

    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        options[key] = next;
        i += 1;
      } else {
        options[key] = true;
      }
      continue;
    }

    positionals.push(token);
  }

  return { positionals, options };
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function safeReadFile(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function messageText(content) {
  if (!Array.isArray(content)) {
    return "";
  }

  const chunks = [];
  for (const item of content) {
    if (item && typeof item.text === "string") {
      chunks.push(item.text);
    }
  }

  return normalizeText(chunks.join(" "));
}

function resolveIndexPath(explicitPath) {
  return explicitPath || DEFAULT_INDEX_PATH;
}

function displayPath(filePath) {
  const home = os.homedir();
  return filePath.startsWith(`${home}/`) ? `~/${filePath.slice(home.length + 1)}` : filePath;
}

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function truncate(value, maxLength) {
  const clean = normalizeText(value);
  if (!clean || clean.length <= maxLength) {
    return clean;
  }

  return `${clean.slice(0, Math.max(0, maxLength - 3)).trim()}...`;
}

function formatTime(value) {
  if (!value) {
    return "unknown";
  }

  return value.replace("T", " ").replace(/:\d{2}\.\d{3}Z$/, "Z");
}

function compareTime(left, right) {
  return Date.parse(left || 0) - Date.parse(right || 0);
}

function sameCwd(record, cwd) {
  return cwd && record && record.cwd === cwd ? 1 : 0;
}

function shortId(value) {
  return value ? value.slice(0, 12) : "unknown";
}

function basenameSafe(value) {
  return value ? path.basename(value) : null;
}

function getLimit(rawLimit) {
  const limit = Number(rawLimit);
  return Number.isFinite(limit) && limit > 0 ? limit : MAX_RESULTS;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
