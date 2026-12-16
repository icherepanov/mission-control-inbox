export {
  AdapterAuthError,
  classifyGoogleFailure,
  type GoogleFailure,
} from "./errors";
export { createOAuthGmailClient, type GmailClient } from "./client";
export { header, gmailThreadUrl, mapGmailThread } from "./map";
export {
  extractHtml,
  fetchFullThread,
  sanitizeEmailHtml,
  type FullMsg,
} from "./full";
export {
  fetchScheduleWindow,
  fetchUpcomingEvents,
  findEventByIcalUid,
  rsvpEvent,
  type CalendarClientLike,
  type RsvpResponse,
  type RsvpResult,
  type ScheduleEvent,
  type UpcomingEvent,
} from "./calendar";
export {
  describeRrule,
  extractThreadIcs,
  inviteAnchorMs,
  parseIcs,
  unfoldIcs,
  type InviteAttendee,
  type ParsedInvite,
  type ThreadIcs,
} from "./invite";
export {
  buildForwardMime,
  buildReplyMime,
  encodeHeader,
  markThreadRead,
  markThreadUnread,
  sendGmailForward,
  sendGmailReply,
  gmailReplyRecipients,
  replyRecipients,
  splitAddressList,
  type ReplyRecipients,
  type GmailSendResult,
} from "./send";
export { createGmailSource, createGmailSourceWithClient, parseCursor } from "./source";
