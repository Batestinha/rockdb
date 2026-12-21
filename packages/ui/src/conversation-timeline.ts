/** Embedded timelines use these styles inside the archive's sandboxed document. */
export const conversationTimelineStyles = `
[data-theme] main { background-image: none; }

.archive-message-row {
  --run-avatar: 32px;
  --run-gap: 8px;
  display: grid;
  gap: var(--run-gap);
  align-items: start;
  min-inline-size: 0;
  box-sizing: border-box;
}
.archive-message-row > .avatar {
  inline-size: var(--run-avatar);
  block-size: var(--run-avatar);
}
.archive-run-content { min-inline-size: 0; }
.archive-message-row .archive-run-content > .message {
  box-sizing: border-box;
  min-inline-size: 0;
  max-inline-size: 100%;
  box-shadow: none;
  padding: 8px 12px;
}
.archive-run-header, .archive-run-time {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}
.archive-run-header { align-items: baseline; gap: 8px; }
.archive-run-header .author { overflow-wrap: anywhere; }
.archive-run-time { display: none; }
.archive-message-tools { display: flex; align-items: center; gap: 2px; }
.archive-message-tools > .message-menu-button {
  position: static;
  background: transparent;
  opacity: 1;
  color: var(--text);
  display: grid;
  place-items: center;
}
.archive-message-tools > button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.archive-message-row:focus-within .archive-message-tools { visibility: visible; }
.archive-message-tools button:hover { background: var(--quote); }

/* Keep chronological activity and its link to the original message in the transcript. */
.archive-timeline-entry[data-archive-message-kind="reaction-event"] .system .message,
.archive-timeline-entry[data-archive-message-type="message_deleted"] .system .message {
  max-inline-size: 100%;
  padding: 2px 6px;
  background: transparent;
  border: 0;
  box-shadow: none;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}
.archive-timeline-entry[data-archive-message-kind="reaction-event"] .system > .avatar,
.archive-timeline-entry[data-archive-message-type="message_deleted"] .system > .avatar { display: none; }
.archive-timeline-entry[data-archive-message-kind="reaction-event"] .system .message {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 6px;
}
.archive-timeline-entry[data-archive-message-kind="reaction-event"] :is(.reaction-event-lead, .reaction-event-emoji) {
  margin: 0;
  color: inherit;
  font-size: inherit;
  font-style: normal;
}
.archive-timeline-entry[data-archive-message-kind="reaction-event"] .reaction-event-emoji { order: -1; }
.archive-timeline-entry[data-archive-message-kind="reaction-event"] .quote {
  max-inline-size: 100%;
  padding: 3px 6px;
  margin: 0;
  font-size: inherit;
}
.archive-timeline-entry[data-archive-message-type="message_deleted"] .system .message-head { margin: 0; }
.archive-timeline-entry[data-archive-message-type="message_deleted"] .system .author { color: inherit; }
[data-theme] .archive-timeline-entry[data-archive-message-kind="reaction-event"] .quote { border-radius: 6px; }
[data-theme] .archive-run-header > time { margin-inline-start: auto; }
@media (hover: hover) {
  .archive-message-tools { opacity: 0; }
  .archive-message-row:is(:hover, :focus-within) .archive-message-tools { opacity: 1; }
}
`;
