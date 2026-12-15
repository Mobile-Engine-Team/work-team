import { z } from "zod";
import { request } from "../workbench/api";
import { useTeam, useTeamQuery } from "./client";

const runInput = z.object({
  runId: z.string().nullable(),
  capturedAt: z.string().nullable(),
  changedAt: z.string().nullable(),
  version: z.number().nullable(),
  projectSpecRevision: z.string().nullable(),
  materials: z.array(z.object({
    id: z.string(),
    name: z.string(),
    issueId: z.string(),
    title: z.string(),
    number: z.number(),
    depth: z.number(),
    version: z.number(),
  })),
});

export function useBlueprintRunInput(issueId: string, enabled: boolean) {
  const {workspace} = useTeam();
  return useTeamQuery(["blueprint-run-input", issueId], () =>
    request(workspace.id, "/blueprint-run-input/" + issueId, runInput), enabled);
}
