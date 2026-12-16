# Server

The Server context exposes authenticated MobileWork capabilities to clients and narrowly scoped external integrations. Its language distinguishes a recording's business identity, its bound session, and the later Agent run.

## Language

**Bound Recording**:
A time-limited association between one SOP ID and one MobileWork workspace/session target. It is the unit to which a Recording Callback Capability is scoped.
_Avoid_: Recording session, callback session

**Bound Session**:
The workspace/session target frozen into a Bound Recording at creation. A Recorder cannot replace or select it during callback.
_Avoid_: Current session, callback-selected session

**SOP ID**:
The caller-supplied business identifier for one SOP recording workflow. It is distinct from the Server-generated Recording ID.
_Avoid_: Recording ID, session ID

**Source Context Message ID**:
A required trace identifier copied from the trusted tool context and verified to belong to the Bound Session when a Bound Recording is created. It does not assert that the referenced message was authored by the user.
_Avoid_: Source user message ID, callback target

**Recording Client**:
The trusted Electron Recording Host that creates a Bound Recording and passes its recording-scoped finish callback binding to the Recorder only during `start_record`, without exposing it to the Agent, UI, argv, environment, stdin, or logs.
_Avoid_: Agent tool result, Recorder

**Recording Expert**:
An Agent-facing workflow that invokes restricted recording tools and later processes a settled Recorder artifact. Platform-specific expert packages share the same Server binding contract.
_Avoid_: Recorder, MobileWork callback service

**Recording Invocation Proof**:
A 15-second, one-shot HMAC-SHA256 proof minted by the built-in recording plugin inside a managed engine's actual tool `execute`. It binds the engine epoch, Session, message, callID, tool, canonical arguments, directory, Agent, issue time, and nonce. The Server verifies and consumes it without querying OpenCode message, ToolPart, or Session busy state. A missing proof requires an engine restart; an invalid, expired, mismatched, rotated, or replayed proof is rejected.
_Avoid_: ToolPart state, client token, Recording Callback Capability, start receipt

**Recorder**:
A platform program that implements the recording lifecycle and produces artifacts. It receives only a short-lived Recording Callback Capability for its own Bound Recording and never receives MobileWork workspace/session identity or client credentials; a Windows Recorder may independently own vendor credentials.
_Avoid_: Recording Client, Recording Expert

**Recording Callback Capability**:
A short-lived credential that authorizes Recording Events for exactly one Bound Recording.
_Avoid_: Client token, callback data, recording secret

**Recording Event**:
The exact `{"event":"finish"}` lifecycle signal sent directly by the Recorder through its Recording Callback Capability. It contains no workspace, Session, path, status, or arbitrary user-authored text.
_Avoid_: Recording message, free-form callback

**Delivery**:
One idempotent attempt to place a Recording Event into its Bound Session. Delivery acceptance is separate from the recording lifecycle and the later Agent run.
_Avoid_: Recording status, Agent result

**Recorder State**:
The persisted observation of whether the Recorder is starting, recording, paused, or processing without implying an Agent run.
_Avoid_: Recording status, Agent reply

**Recorder Completion**:
The terminal state meaning recording and artifact processing are complete. It is distinct from cancellation and Agent Run Completion.
_Avoid_: Agent completion, Event Acceptance

**Recorder Cancellation**:
The terminal state produced by an explicit UI cancellation or the Recording Deadline. It is distinct from a processing failure.
_Avoid_: Recorder failure, Agent cancellation

**Event Acceptance**:
The point at which the Bound Session has accepted the event's synthetic user turn. It does not mean the Agent run has completed successfully.
_Avoid_: Recording success, Agent completion

**Agent Run Completion**:
The later outcome of the Agent run awakened by a terminal Recording Event. It is outside the Recorder's callback lifecycle.
_Avoid_: Recorder completion, callback accepted
