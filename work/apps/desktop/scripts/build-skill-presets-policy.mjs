export function preservedUnpublishedSkillIds(...groups) {
  return [...new Set(groups.flat().map((id) => String(id ?? "").trim()).filter(Boolean))];
}

export function shouldRemovePresetSkillDirectory(
  entry,
  allowedSkillIds,
  preservedSkillIds,
) {
  return (
    entry.isDirectory()
    && !allowedSkillIds.has(entry.name)
    && !preservedSkillIds.has(entry.name)
  );
}

export function publicPresetSkill(existingSkill) {
  if (!existingSkill) return {};
  const {
    internal: _internal,
    requiredAtStartup: _requiredAtStartup,
    ...publicSkill
  } = existingSkill;
  return publicSkill;
}

export function manifestOnlyPresetSkills(existingSkills, allowedSkills) {
  const allowedById = new Map(allowedSkills.map((skill) => [skill.id, skill]));
  return existingSkills.map((skill) => {
    const allowed = allowedById.get(skill.id);
    if (!allowed) return skill;
    return {
      ...skill,
      ...(Object.hasOwn(allowed, "defaultEnabled")
        ? { defaultEnabled: Boolean(allowed.defaultEnabled) }
        : {}),
    };
  });
}
