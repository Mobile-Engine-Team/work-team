/** @jsxImportSource react */
import { useState } from "react";

import type { SkillPreset } from "../shared/builtin-presets";
import { BrandButton } from "../shared/ui-atoms";
import { Field, fieldInputClass, ModalShell } from "../shared/modal-shell";

const TRUST_OPTIONS: Array<{ value: SkillPreset["trustLevel"]; label: string }> = [
  { value: "official", label: "官方" },
  { value: "verified", label: "已验证" },
  { value: "third_party", label: "第三方" },
];

/**
 * Edit a user-created (custom) skill (issue #141). Only the display/behaviour
 * metadata is editable — `name / description / category / allowedTools /
 * trustLevel` — none of which is the skill's identity. The `id` is kept stable
 * so the registry key and on-disk SKILL.md path don't move. Preset / packaged
 * skills are read-only and never reach this modal.
 */
export function EditSkillModal({
  skill,
  onClose,
  onSave,
}: {
  skill: SkillPreset;
  onClose: () => void;
  onSave: (skill: SkillPreset) => void | Promise<void>;
}) {
  const [name, setName] = useState(skill.name);
  const [description, setDescription] = useState(skill.description);
  const [category, setCategory] = useState(skill.category);
  const [trustLevel, setTrustLevel] = useState<SkillPreset["trustLevel"]>(skill.trustLevel);
  const [tools, setTools] = useState(skill.allowedTools.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const errorMessage = (value: unknown) => (value instanceof Error ? value.message : "保存失败");

  const handleSubmit = async () => {
    const allowedTools = tools
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const updated: SkillPreset = {
      ...skill,
      name: name.trim() || skill.name,
      description: description.trim(),
      category: category.trim() || skill.category,
      trustLevel,
      allowedTools,
    };
    setSaving(true);
    setError("");
    try {
      await onSave(updated);
    } catch (value) {
      setError(errorMessage(value));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title="修改技能"
      onClose={onClose}
      width={600}
      closeOnBackdropClick={false}
      footer={
        <>
          <BrandButton variant="outline" onClick={onClose}>
            取消
          </BrandButton>
          <BrandButton onClick={() => void handleSubmit()}>{saving ? "保存中…" : "保存"}</BrandButton>
        </>
      }
    >
      <Field label="技能名称">
        <input className={fieldInputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：周报自动汇总" />
      </Field>
      <Field label="能力描述" hint="保存后会同步更新工作区内的 SKILL.md。">
        <textarea
          className={`${fieldInputClass} min-h-[120px] resize-y`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="描述这个技能的目标、输入、输出与使用场景…"
        />
      </Field>
      <Field label="分类">
        <input className={fieldInputClass} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="例如：办公协同" />
      </Field>
      <Field label="信任级别">
        <select
          className={fieldInputClass}
          value={trustLevel}
          onChange={(e) => setTrustLevel(e.target.value as SkillPreset["trustLevel"])}
        >
          {TRUST_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="允许的工具" hint="以英文逗号分隔，例如：write, edit, bash。">
        <input className={fieldInputClass} value={tools} onChange={(e) => setTools(e.target.value)} placeholder="write, edit" />
      </Field>
      {error ? <div className="mt-3 text-sm text-[var(--mw-danger)]">{error}</div> : null}
    </ModalShell>
  );
}
