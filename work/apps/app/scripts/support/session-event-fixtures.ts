type UserMessageUpdatedEvent = {
  type: "message.updated";
  properties: {
    info: {
      id: string;
      sessionID: string;
      role: "user";
      time: { created: number };
    };
  };
};

type AssistantMessageUpdatedEvent = {
  type: "message.updated";
  properties: {
    info: {
      id: string;
      sessionID: string;
      role: "assistant";
      parentID?: string;
      finish?: string;
      time: { created: number; completed?: number };
    };
  };
};

type SessionTitleUpdatedEvent = {
  type: "session.updated";
  properties: {
    info: {
      id: string;
      title: string;
      time: { created: number; updated: number };
    };
  };
};

type TextPartUpdatedEvent = {
  type: "message.part.updated";
  properties: {
    part: {
      id: string;
      sessionID: string;
      messageID: string;
      type: "text";
      text: string;
    };
  };
};

type TextDeltaEvent = {
  type: "message.part.delta";
  properties: {
    sessionID: string;
    messageID: string;
    partID: string;
    field: "text";
    delta: string;
  };
};

type SessionStatusEvent = {
  type: "session.status";
  properties: {
    sessionID: string;
    status: { type: "busy" | "idle" };
  };
};

type SessionIdleEvent = {
  type: "session.idle";
  properties: { sessionID: string };
};

export function createSessionEventFixtures(sessionId: string) {
  const assistantMessageUpdated = (
    id: string,
    created: number,
    options: { parentID?: string; completed?: number; finish?: string } = {},
  ): AssistantMessageUpdatedEvent => ({
    type: "message.updated",
    properties: {
      info: {
        id,
        sessionID: sessionId,
        role: "assistant",
        ...(options.parentID ? { parentID: options.parentID } : {}),
        ...(options.finish ? { finish: options.finish } : {}),
        time: {
          created,
          ...(options.completed === undefined ? {} : { completed: options.completed }),
        },
      },
    },
  });

  return {
    userMessageUpdated: (id: string, created: number): UserMessageUpdatedEvent => ({
      type: "message.updated",
      properties: { info: { id, sessionID: sessionId, role: "user", time: { created } } },
    }),
    assistantMessageUpdated,
    assistantCompleted: (id: string, parentID: string, created: number): AssistantMessageUpdatedEvent =>
      assistantMessageUpdated(id, created, {
        parentID,
        completed: created + 1,
        finish: "stop",
      }),
    sessionTitleUpdated: (title: string): SessionTitleUpdatedEvent => ({
      type: "session.updated",
      properties: { info: { id: sessionId, title, time: { created: 1, updated: 2 } } },
    }),
    textPartUpdated: (partId: string, messageId: string, text: string): TextPartUpdatedEvent => ({
      type: "message.part.updated",
      properties: {
        part: { id: partId, sessionID: sessionId, messageID: messageId, type: "text", text },
      },
    }),
    textDelta: (partId: string, messageId: string, delta: string): TextDeltaEvent => ({
      type: "message.part.delta",
      properties: { sessionID: sessionId, messageID: messageId, partID: partId, field: "text", delta },
    }),
    sessionStatus: (type: "busy" | "idle"): SessionStatusEvent => ({
      type: "session.status",
      properties: { sessionID: sessionId, status: { type } },
    }),
    sessionIdle: (): SessionIdleEvent => ({
      type: "session.idle",
      properties: { sessionID: sessionId },
    }),
  };
}
