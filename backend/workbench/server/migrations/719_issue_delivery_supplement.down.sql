DROP TRIGGER mobilework_reroute_delivery_supplement ON issue;
DROP FUNCTION reroute_issue_delivery_supplement();
DROP TRIGGER mobilework_completed_delivery_upload ON attachment;
DROP FUNCTION guard_completed_delivery_upload();
DROP TRIGGER mobilework_close_delivery_supplement ON issue;
DROP FUNCTION close_issue_delivery_supplement();
DROP TABLE issue_delivery_supplement;
