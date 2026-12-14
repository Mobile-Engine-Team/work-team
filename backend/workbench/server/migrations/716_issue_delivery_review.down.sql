DROP TRIGGER mobilework_issue_review_record ON issue;
DROP FUNCTION record_issue_review_delivery();
DROP TRIGGER mobilework_issue_review_guard ON issue;
DROP FUNCTION guard_issue_review();
DROP FUNCTION issue_delivery_files(uuid);
DROP FUNCTION issue_requires_review(issue);
DROP TABLE issue_delivery_review;
ALTER TABLE issue DROP COLUMN review_required;
