DROP FUNCTION reconcile_blueprint_missing_delivery();
DELETE FROM inbox_item WHERE type='blueprint_delivery_missing';
DROP TABLE blueprint_missing_delivery_notice;
