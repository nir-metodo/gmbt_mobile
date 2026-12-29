// @mentions in the chat composers. Mirrors the web composer (ChatContainer.js): a picked mention is NOT left in the
// text box as plain "@name" (that looked identical to typed text, so nobody could tell if the tag really attached).
// It becomes an attached chip, and the message that goes to the team is "@name1 @name2 <typed text>". The backend
// keys off the mentionedUsers list (CreateInternalMessage), the text only carries the names for display.

export interface MentionedUser {
  userId: string;
  userName: string;
}

// uID the backend recognises as "run this instruction" (CreateInternalMessage -> HandleGambotAiMention).
export const GAMBOT_AI_USER_ID = 'gambot-ai';

// Drops the "@query" being typed (the LAST '@' up to the end of the text) and keeps everything before it.
// Same token the composers' picker triggers on (text.lastIndexOf('@')).
export function stripTrailingMentionQuery(text: string): string {
  const atIdx = text.lastIndexOf('@');
  return atIdx >= 0 ? text.slice(0, atIdx) : text;
}

// Final text of a message with attached mentions: "@a @b text" (web parity). No mentions -> the trimmed text.
export function composeMentionMessage(mentions: MentionedUser[] | undefined | null, text: string): string {
  const body = text.trim();
  if (!mentions || mentions.length === 0) return body;
  const names = mentions.map((m) => `@${m.userName}`).join(' ');
  return `${names} ${body}`.trim();
}
