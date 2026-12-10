from pathlib import Path
import sys
server=Path(sys.argv[1])
p=server/'cmd/server/router.go'
s=p.read_text();needle='r.Put("/api/workbench/preferences", h.MemberPreferences)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/response-mode/{kind}/{id}", h.AgentResponseMode)\n            r.Put("/api/workbench/response-mode/{kind}/{id}", h.AgentResponseMode)')
p.write_text(s)
p=server/'cmd/server/main.go';s=p.read_text();needle='go h.RunAgentPatrol(sweepCtx)';assert s.count(needle)==1;s=s.replace(needle,needle+'\n\tgo h.RunAgentCooperation(sweepCtx)');p.write_text(s)
# Configured task comments use the event judge; explicit @ and replies were routed above.
p=server/'internal/handler/comment.go';s=p.read_text()
needle='\tif trigger, ok := h.routeAssigneeFallback(ctx, issue, actorType, actorID, opts); ok {'
assert s.count(needle)==1
s=s.replace(needle,'\tif h.taskHasResponseMode(ctx,issue) { return nil,nil }\n'+needle)
p.write_text(s)
