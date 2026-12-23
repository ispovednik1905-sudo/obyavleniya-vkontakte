-- 019_queue_update_action: allow update tasks for sold/available mark propagation.
ALTER TABLE publish_queue DROP CONSTRAINT IF EXISTS publish_queue_action_check;
ALTER TABLE publish_queue
  ADD CONSTRAINT publish_queue_action_check
  CHECK (action IN ('publish', 'hide', 'delete', 'update'));
