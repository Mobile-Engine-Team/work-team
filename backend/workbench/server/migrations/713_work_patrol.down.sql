DROP TABLE work_patrol_review;
DROP TABLE work_patrol_mute;
DROP TABLE work_patrol_policy;
ALTER TABLE collaboration_message ENABLE TRIGGER agent_response_room;
ALTER TABLE comment ENABLE TRIGGER agent_response_comment;
ALTER TABLE issue ENABLE TRIGGER agent_response_status;
