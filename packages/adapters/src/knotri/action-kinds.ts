/**
 * Executor tool names mapped onto the covenant's vocabulary. This lives in the adapter layer on
 * purpose: the kernel must not know what Rakazo calls its tools, and a covenant must not have to
 * name a vendor's tool to forbid an action.
 *
 * A rule may name any label here, so "pay" catches `request_purchase` and "send" catches both a
 * message and an email. Unknown tools fall back to their own name plus `custom`, which means a
 * covenant can always forbid them by name once someone has seen one.
 */
const ACTION_KINDS: Record<string, string[]> = {
  request_purchase: ["purchase", "pay", "payment"],
  purchase_status: ["purchase", "read"],
  browser_navigate: ["navigate", "browse"],
  browser_act: ["click", "type", "navigate", "browse"],
  browser_snapshot: ["read", "browse"],
  computer_observe: ["read", "computer"],
  computer_act: ["click", "type", "computer"],
  shell: ["run", "terminal", "execute"],
  run_command: ["run", "terminal", "execute"],
  write_file: ["write", "file"],
  read_file: ["read", "file"],
  list_files: ["read", "file"],
  upload_file: ["upload", "file"],
  web_fetch: ["fetch", "network", "read"],
  web_search: ["search", "network", "read"],
  send_email: ["send", "send_email", "message"],
  message_user: ["send", "message"],
  create_calendar_event: ["calendar", "write"],
  create_reminder: ["reminder", "write"],
  generate_secret: ["secret", "write"],
  request_secret: ["secret", "read"],
  connect_app: ["connect", "write"],
  schedule_create: ["schedule", "write"],
  schedule_update: ["schedule", "write"],
  schedule_cancel: ["schedule", "write"],
  run_subagent: ["delegate"],
  spawn_bot: ["delegate"],
  organize_bot: ["write", "delegate"],
  generate_image: ["generate", "write"],
  generate_video: ["generate", "write"],
  request_takeover: ["computer"],
};

/** Every label an action answers to. Deterministic, so a decision is reproducible. */
export function actionKindsForTool(toolName: string): string[] {
  const mapped = ACTION_KINDS[toolName];
  if (mapped) return [...new Set([toolName, ...mapped])];
  return [toolName, "custom"];
}

/** A target fragment taken from the arguments, so a rule can forbid a site rather than a tool. */
export function actionTargetOf(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  for (const key of ["url", "target", "href", "site", "to", "recipient", "path"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 2000) return value;
  }
  return undefined;
}
