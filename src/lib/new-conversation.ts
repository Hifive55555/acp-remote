import type { ActionResult, CreateConversationOptions, PromptAttachment } from "./types";

export type PendingConversation = {
  key: string;
  title: string;
  workspaceName: string;
  workspacePath?: string;
  profileId?: string;
  filesSide?: "A" | "B";
  peerId?: string;
  workspaceId?: string;
  hostName: string;
  harnessKind: string;
  harnessName: string;
  create: () => Promise<ActionResult>;
};

/** A-side files are the same workspace across Harnesses/Hosts. B-side paths
 * and shared workspace IDs only identify a workspace on their own machine. */
export function hostWorkspaceDraftKey(options: CreateConversationOptions): string {
  if (options.filesSide === "B") {
    return JSON.stringify([
      "remote", options.profileId ?? "", options.remoteWorkspace?.trim().replace(/\/+$/, "") || "",
    ]);
  }
  const path = options.localWorkspace?.trim().replace(/[\\/]+$/, "") ?? "";
  return JSON.stringify(["local", path]);
}

export function peerWorkspaceDraftKey(peerId: string, workspaceId: string): string {
  return JSON.stringify(["peer", peerId, workspaceId]);
}

type Send = (id: string, text: string, attachments?: PromptAttachment[]) => Promise<ActionResult>;

/**
 * A draft has no stored conversation before this call. If create returns an
 * ID but startup/send fails, keep that ID so the composer can move to the new
 * session with the unsent draft instead of creating another session on retry.
 */
export async function sendFirstPrompt(
  create: PendingConversation["create"],
  send: Send,
  text: string,
  attachments?: PromptAttachment[],
): Promise<ActionResult> {
  let id: string | undefined;
  try {
    const result = await create();
    id = result.id;
    if (!result.ok || !id) return { ...result, ok: false };
    const sent = await send(id, text, attachments);
    return { ...sent, id };
  } catch (error) {
    return { ok: false, id, error: error instanceof Error ? error.message : String(error) };
  }
}
