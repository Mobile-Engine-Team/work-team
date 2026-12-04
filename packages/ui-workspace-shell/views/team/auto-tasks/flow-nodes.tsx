import { memo, type ReactNode } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Bell, Hourglass, Play, Zap } from "lucide-react";
import { TRIGGER_OPTIONS, WAIT_EVENT_OPTIONS, type RelayNode } from "./api";

export type FlowNodeData = {
  relay: RelayNode;
  selected?: boolean;
};

function summary(relay: RelayNode): string {
  if (relay.type === "trigger") {
    const event = String(relay.config.event || "");
    const label = TRIGGER_OPTIONS.find((o) => o.value === event)?.label || event || "触发";
    const kw = String(relay.config.keyword || "").trim();
    return kw ? `${label} · 「${kw}」` : label;
  }
  if (relay.type === "notify") {
    return String(relay.config.message || "").trim() || "通知成员";
  }
  if (relay.type === "wait") {
    const event = String(relay.config.event || "");
    const label = WAIT_EVENT_OPTIONS.find((o) => o.value === event)?.label || event || "等待事件";
    const status = String(relay.config.status || "").trim();
    const prefix = String(relay.config.title_prefix || "").trim();
    const bits = [label];
    if (status) bits.push(`→ ${status}`);
    if (prefix) bits.push(prefix);
    return bits.join(" · ");
  }
  const prompt = String(relay.config.prompt || "").trim();
  const when = String(relay.config.continue_when || "");
  const waitEvent = String(relay.config.wait_event || "").trim();
  let gate = "";
  if (when === "immediate") gate = "立刻继续";
  else if (when === "event" || waitEvent) {
    const label =
      WAIT_EVENT_OPTIONS.find((o) => o.value === waitEvent)?.label || waitEvent || "业务事件";
    gate = `等到${label}`;
  } else {
    gate = "做完再继续";
  }
  const body = prompt ? prompt.slice(0, 28) : "请求智能体执行";
  return `${body} · ${gate}`;
}

function FlowCard({
  kind,
  title,
  body,
  icon,
}: {
  kind: string;
  title: string;
  body: string;
  icon: ReactNode;
}) {
  return (
    <div className="auto-flow-card" data-kind={kind}>
      <header>
        <span className="auto-flow-card-icon">{icon}</span>
        <strong>{title}</strong>
      </header>
      <p>{body}</p>
    </div>
  );
}

export const TriggerFlowNode = memo(function TriggerFlowNode({ data }: NodeProps) {
  const relay = (data as FlowNodeData).relay;
  return (
    <>
      <FlowCard kind="trigger" title="触发源" body={summary(relay)} icon={<Zap size={14} />} />
      <Handle type="source" position={Position.Right} id="out" />
    </>
  );
});

export const NotifyFlowNode = memo(function NotifyFlowNode({ data }: NodeProps) {
  const relay = (data as FlowNodeData).relay;
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" />
      <FlowCard kind="notify" title="通知" body={summary(relay)} icon={<Bell size={14} />} />
      <Handle type="source" position={Position.Right} id="out" />
    </>
  );
});

export const RunFlowNode = memo(function RunFlowNode({ data }: NodeProps) {
  const relay = (data as FlowNodeData).relay;
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" />
      <FlowCard kind="run" title="请求执行" body={summary(relay)} icon={<Play size={14} />} />
      <Handle type="source" position={Position.Right} id="out" />
    </>
  );
});

export const WaitFlowNode = memo(function WaitFlowNode({ data }: NodeProps) {
  const relay = (data as FlowNodeData).relay;
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" />
      <FlowCard kind="wait" title="等待" body={summary(relay)} icon={<Hourglass size={14} />} />
      <Handle type="source" position={Position.Right} id="out" />
    </>
  );
});

export const flowNodeTypes = {
  trigger: TriggerFlowNode,
  notify: NotifyFlowNode,
  run: RunFlowNode,
  wait: WaitFlowNode,
};
